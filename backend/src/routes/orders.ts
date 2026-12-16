// backend/src/routes/orders.ts
import express from 'express';
import { PrismaClient, OrderStatus, Prisma, Activity, UserRole } from '@prisma/client';
import { authMiddleware } from '../middleware/auth';
import {
  assertCanAccessOrder,
  assertLivreurStatusTransition,
  assertSuiviStatusTransition,
  assertSuiviDeliveryServiceAccess,
  buildOrderAccessWhere,
  denyLivreurMutation,
  denySuiviRestrictedMutation,
  getUserDeliveryServiceIds,
  resolveOrderSellerUserId,
  OrderAccessError,
} from '../utils/order-access';
import {
  canChangeOrderFulfillmentLocation,
  orderLocationErrorToHttp,
  orderLocationSelect,
  resolveOptionalSellableLocationId,
} from '../utils/order-location';
import { getInventoryMode } from '../services/InventoryMode';
import { OrderAccessoryInventory } from '../services/OrderAccessoryInventory';
import { reservationErrorToHttp, ReservationDomainError } from '../services/ReservationService';
import { cutoverErrorToHttp, CutoverFreezeService, CutoverDomainError } from '../services/CutoverFreezeService';
import { LegacyOrderTransitionService } from '../services/LegacyOrderTransitionService';
import {
  ReportDateError,
  endOfBusinessToday,
  isOpenOrderStatus,
  isStockDeductedStatus,
  resolveReportPatch,
  type ReportPatch,
} from '../utils/order-status';
import { AmanaParcelTrackingService } from '../services/AmanaParcelTrackingService';
import {
  assertValidDeliveredByChoice,
  deliveredByErrorToHttp,
  parseDeliveredByUserId,
  resolveDeliveredByOnDeliver,
} from '../utils/order-delivered-by';
import {
  assertSoftSleepLivreurForOrder,
  closeInProgressAttempt,
  createInProgressAttempt,
  loadLastReturnedAttemptMap,
  parseAssignedLivreurId,
  softSleepErrorToHttp,
  withLastReturnedAttempt,
} from '../utils/softsleep-delivery';
import { DeliveryAttemptResult, DeliveryFulfillmentMode } from '@prisma/client';

const router = express.Router();
const prisma = new PrismaClient();
const orderAccessoryInventory = new OrderAccessoryInventory(prisma);
const cutoverFreeze = new CutoverFreezeService(prisma);
const legacyTransitions = new LegacyOrderTransitionService(prisma);
const amanaParcelTracking = new AmanaParcelTrackingService(prisma);

const DEFAULT_UNPAGINATED_DAYS = 90;
const DEFAULT_UNPAGINATED_LIMIT = 300;
const DEFAULT_PAGINATED_LIMIT = 25;
const MAX_PAGINATED_LIMIT = 200;

/** Express can expose duplicate keys as string[]; normalize to a single trimmed string. */
function firstQueryString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const v = Array.isArray(value) ? value[0] : value;
  const s = String(v).trim();
  return s.length ? s : undefined;
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value || value === 'all') return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Timestamps for status milestones — keep first inProcessAt, refresh deliveredAt on each delivery. */
function orderStatusTimestampPatch(
  previousStatus: OrderStatus | string,
  nextStatus: OrderStatus | string | undefined | null,
  current: { inProcessAt?: Date | null; deliveredAt?: Date | null; expedieAt?: Date | null }
): { inProcessAt?: Date; deliveredAt?: Date; expedieAt?: Date } {
  if (!nextStatus || nextStatus === previousStatus) return {};
  const now = new Date();
  const patch: { inProcessAt?: Date; deliveredAt?: Date; expedieAt?: Date } = {};
  if (nextStatus === OrderStatus.IN_PROCESS && !current.inProcessAt) {
    patch.inProcessAt = now;
  }
  if (nextStatus === OrderStatus.EXPEDIE) {
    patch.expedieAt = now;
  }
  if (nextStatus === OrderStatus.DELIVERED) {
    patch.deliveredAt = now;
    // If delivered without ever recording IN_PROCESS, stamp both
    if (!current.inProcessAt) {
      patch.inProcessAt = now;
    }
  }
  return patch;
}

/**
 * Resolve delivery filter from several query shapes (prod-safe):
 * - deliveryServiceId=12 (preferred)
 * - deliveryService=12 (numeric string → id)
 * - deliveryService=Some+Name (substring match on service name)
 * - deliveryServiceName=… (explicit name / partial name)
 */
async function applyDeliveryServiceFilter(
  where: Record<string, unknown>,
  query: express.Request['query']
) {
  const idParam = parsePositiveInt(firstQueryString(query.deliveryServiceId));
  const legacyParam = firstQueryString(query.deliveryService);
  const nameParam = firstQueryString(query.deliveryServiceName);

  let resolvedId: number | null = idParam;

  if (resolvedId === null && legacyParam && legacyParam !== 'all') {
    if (/^\d+$/.test(legacyParam)) {
      resolvedId = parsePositiveInt(legacyParam);
    }
  }

  if (resolvedId !== null) {
    where.deliveryServiceId = resolvedId;
    return;
  }

  const nameFromDedicated =
    nameParam && nameParam !== 'all' ? nameParam.trim() : '';
  const nameFromLegacy =
    legacyParam &&
    legacyParam !== 'all' &&
    !/^\d+$/.test(legacyParam.trim())
      ? legacyParam.trim()
      : '';
  const nameSearch = nameFromDedicated || nameFromLegacy;

  if (!nameSearch) return;

  // Case-insensitive partial match (works across MySQL collations)
  const likePattern = `%${nameSearch.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT id FROM DeliveryService WHERE LOWER(name) LIKE LOWER(${likePattern})
  `;
  const matchingIds = [...new Set(rows.map((r) => r.id))];

  if (matchingIds.length === 0) {
    where.id = { in: [] };
  } else if (matchingIds.length === 1) {
    where.deliveryServiceId = matchingIds[0];
  } else {
    where.deliveryServiceId = { in: matchingIds };
  }
}

// Get order statistics
router.get('/stats', authMiddleware, async (req, res) => {
  try {
    const where = await buildOrderAccessWhere(req.user!);
    
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const oneWeekAgo = new Date(today);
    oneWeekAgo.setDate(today.getDate() - 7);
    
    const oneMonthAgo = new Date(today);
    oneMonthAgo.setDate(today.getDate() - 30);

    const [
      totalOrders,
      deliveredOrders,
      todayOrdersCount,
      totalLastWeek,
      deliveredLastWeek,
      totalLastMonth,
      deliveredLastMonth
    ] = await Promise.all([
      // Total orders
      prisma.order.count({ where }),
      // Total delivered
      prisma.order.count({ where: { ...where, status: 'DELIVERED' } }),
      // Today's orders
      prisma.order.count({ 
        where: { 
          ...where, 
          createdAt: { gte: today } 
        } 
      }),
      // Last week total
      prisma.order.count({ 
        where: { 
          ...where, 
          createdAt: { gte: oneWeekAgo } 
        } 
      }),
      // Last week delivered
      prisma.order.count({ 
        where: { 
          ...where, 
          status: 'DELIVERED',
          createdAt: { gte: oneWeekAgo } 
        } 
      }),
      // Last month total
      prisma.order.count({ 
        where: { 
          ...where, 
          createdAt: { gte: oneMonthAgo } 
        } 
      }),
      // Last month delivered
      prisma.order.count({ 
        where: { 
          ...where, 
          status: 'DELIVERED',
          createdAt: { gte: oneMonthAgo } 
        } 
      })
    ]);

    res.json({
      totalOrders,
      deliveredOrders,
      todayOrdersCount,
      totalLastWeek,
      deliveredLastWeek,
      totalLastMonth,
      deliveredLastMonth
    });
  } catch (error) {
    console.error('Error fetching order stats:', error);
    res.status(500).json({ error: 'Failed to fetch order stats' });
  }
});

// Livreur monthly overview (livreur role only)
router.get('/livreur-stats', authMiddleware, async (req, res) => {
  try {
    if (req.user!.role !== UserRole.LIVREUR) {
      return res.status(403).json({ error: 'Livreur access only' });
    }

    const baseWhere = await buildOrderAccessWhere(req.user!);
    const monthParam = firstQueryString(req.query.month);

    const now = new Date();
    let year = now.getFullYear();
    let month = now.getMonth() + 1;

    if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
      const [y, m] = monthParam.split('-').map(Number);
      if (y >= 2000 && m >= 1 && m <= 12) {
        year = y;
        month = m;
      }
    }

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const monthStart = new Date(year, month - 1, 1, 0, 0, 0, 0);
    const monthEnd = new Date(year, month, 0, 23, 59, 59, 999);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const monthWhere = {
      ...baseWhere,
      createdAt: { gte: monthStart, lte: monthEnd },
    };

    // Deliveries are credited to the livreur and dated by deliveredAt.
    const myDelivered = {
      status: OrderStatus.DELIVERED,
      deliveredByUserId: req.user!.id,
    };
    const myDeliveredMonth = {
      ...myDelivered,
      deliveredAt: { gte: monthStart, lte: monthEnd },
    };

    const [
      totalMonth,
      pendingMonth,
      inProcessMonth,
      deliveredMonthAgg,
      returnedMonth,
      reportedMonth,
      todayTotal,
      todayDelivered,
      allPending,
      allReported,
      unpaidAgg,
    ] = await Promise.all([
      prisma.order.count({ where: monthWhere }),
      prisma.order.count({ where: { ...monthWhere, status: OrderStatus.PENDING } }),
      prisma.order.count({ where: { ...monthWhere, status: OrderStatus.IN_PROCESS } }),
      prisma.order.aggregate({
        where: myDeliveredMonth,
        _count: { id: true },
        _sum: { totalAmount: true },
      }),
      prisma.order.count({ where: { ...monthWhere, status: OrderStatus.RETURNED } }),
      prisma.order.count({ where: { ...monthWhere, status: OrderStatus.REPORTED } }),
      prisma.order.count({
        where: { ...baseWhere, createdAt: { gte: today, lt: tomorrow } },
      }),
      prisma.order.count({
        where: { ...myDelivered, deliveredAt: { gte: today, lt: tomorrow } },
      }),
      prisma.order.count({ where: { ...baseWhere, status: OrderStatus.PENDING } }),
      prisma.order.count({ where: { ...baseWhere, status: OrderStatus.REPORTED } }),
      prisma.order.aggregate({
        where: { ...myDelivered, isPaid: false },
        _count: { id: true },
        _sum: { totalAmount: true },
      }),
    ]);

    const deliveredMonth = deliveredMonthAgg._count.id;
    const deliveryRate = totalMonth > 0 ? Math.min(100, Math.round((deliveredMonth / totalMonth) * 100)) : 0;

    res.json({
      month: monthKey,
      totalMonth,
      pendingMonth,
      inProcessMonth,
      deliveredMonth,
      deliveredAmountMonth: Number(deliveredMonthAgg._sum.totalAmount ?? 0),
      returnedMonth,
      reportedMonth,
      todayTotal,
      todayDelivered,
      allPending,
      allReported,
      unpaidCount: unpaidAgg._count.id,
      unpaidAmount: Number(unpaidAgg._sum.totalAmount ?? 0),
      deliveryRate,
    });
  } catch (error) {
    console.error('Error fetching livreur stats:', error);
    res.status(500).json({ error: 'Failed to fetch livreur stats' });
  }
});

/** SoftSleep livreur workload: how many EXPEDIE orders each livreur currently holds. */
router.get('/livreur-workload', authMiddleware, async (req, res) => {
  try {
    const role = req.user!.role;
    if (role !== UserRole.ADMIN && role !== UserRole.SUIVI) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const deliveryServiceId = parsePositiveInt(firstQueryString(req.query.deliveryServiceId));

    const livreurWhere: Prisma.UserWhereInput = {
      role: UserRole.LIVREUR,
      active: true,
      deliveryServices: {
        some: {
          deliveryService: {
            fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP,
            ...(deliveryServiceId ? { id: deliveryServiceId } : { active: true }),
          },
        },
      },
    };

    const livreurs = await prisma.user.findMany({
      where: livreurWhere,
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });

    const counts = await prisma.order.groupBy({
      by: ['assignedLivreurId'],
      where: {
        status: OrderStatus.EXPEDIE,
        assignedLivreurId: { in: livreurs.map((l) => l.id) },
        ...(deliveryServiceId ? { deliveryServiceId } : {}),
        deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP },
      },
      _count: { id: true },
    });

    const countMap = new Map(
      counts
        .filter((c) => c.assignedLivreurId != null)
        .map((c) => [c.assignedLivreurId as number, c._count.id])
    );

    res.json(
      livreurs.map((l) => ({
        livreurId: l.id,
        name: l.name,
        expedieCount: countMap.get(l.id) ?? 0,
      }))
    );
  } catch (error) {
    console.error('Error fetching livreur workload:', error);
    res.status(500).json({ error: 'Failed to fetch livreur workload' });
  }
});

// Get all orders
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { 
      page, 
      limit, 
      status, 
      search, 
      salesman, 
      confirmationUserId,
      productId,
      variantId,
      startDate, 
      endDate,
      dateFilter 
    } = req.query;

    // Kept separate so query filters (deliveryServiceId, OR search, ...) can never widen access.
    const accessWhere = await buildOrderAccessWhere(req.user!);
    const where: any = {};
    const isAdmin = req.user?.role === UserRole.ADMIN;
    const isLivreur = req.user?.role === UserRole.LIVREUR;
    const isSuivi = req.user?.role === UserRole.SUIVI;
    const hasPagination = typeof page !== 'undefined';
    const hasExplicitDateFilter = Boolean(dateFilter || (startDate && endDate));

    // Apply filters
    if (status && status !== 'all') {
      where.status = status.toString().toUpperCase();
    }

    const statusesParam = firstQueryString(req.query.statuses);
    if (statusesParam && statusesParam !== 'all') {
      const allowed = new Set(Object.values(OrderStatus));
      const list = [...new Set(
        statusesParam
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s): s is OrderStatus => allowed.has(s as OrderStatus))
      )];
      if (list.length === 1) {
        where.status = list[0];
      } else if (list.length > 1) {
        where.status = { in: list };
      }
    }

    // Reported orders whose report date has arrived (or was never set)
    if (firstQueryString(req.query.reportDue) === 'true') {
      where.status = OrderStatus.REPORTED;
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        { OR: [{ reportedUntil: null }, { reportedUntil: { lte: endOfBusinessToday() } }] },
      ];
    }

    if (search) {
      const searchStr = search.toString();
      where.OR = [
        { customerName: { contains: searchStr } }, // Remove mode: 'insensitive' for MySQL compatibility if needed, but Prisma usually handles it
        { phone: { contains: searchStr } },
        { city: { contains: searchStr } },
        { address: { contains: searchStr } },
        { deliveryService: { name: { contains: searchStr } } },
        { user: { name: { contains: searchStr } } },
        { confirmationUser: { name: { contains: searchStr } } },
        { trackingCode: { contains: searchStr } },
        // For ID search, we need to check if it's a valid number
        ...(isNaN(Number(searchStr)) ? [] : [{ id: Number(searchStr) }])
      ];
    }

    const salesmanIdParam = parsePositiveInt(firstQueryString(req.query.salesmanId));
    if (isAdmin && salesmanIdParam !== null) {
      where.userId = salesmanIdParam;
    } else if (isAdmin && salesman && salesman !== 'all') {
      where.user = {
        name: salesman.toString()
      };
    }

    if (isLivreur || isSuivi) {
      delete where.userId;
    }

    const confirmationUserIdParam = parsePositiveInt(firstQueryString(confirmationUserId));
    if (confirmationUserIdParam !== null) {
      where.confirmationUserId = confirmationUserIdParam;
    }

    await applyDeliveryServiceFilter(where, req.query);

    const cityParam = firstQueryString(req.query.city);
    if (cityParam && cityParam !== 'all') {
      where.city = cityParam;
    }

    const variantIdParam = parsePositiveInt(firstQueryString(variantId));
    const productIdsParam = firstQueryString(req.query.productIds);
    const productIdList = productIdsParam
      ? [...new Set(
          productIdsParam
            .split(',')
            .map((s) => parseInt(s.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        )]
      : [];

    if (variantIdParam !== null) {
      where.orderItems = {
        some: {
          variantId: variantIdParam,
        },
      };
    } else if (productIdList.length > 0) {
      where.orderItems = {
        some: {
          variant: {
            productId: { in: productIdList },
          },
        },
      };
    } else if (productId && productId !== 'all' && !Number.isNaN(Number(productId))) {
      where.orderItems = {
        some: {
          variant: {
            productId: Number(productId)
          }
        }
      };
    }

    const paidParam = firstQueryString(req.query.isPaid);
    if (paidParam === 'true') where.isPaid = true;
    if (paidParam === 'false') where.isPaid = false;

    const deliveredByParam = firstQueryString(req.query.deliveredByUserId);
    if (!isLivreur && deliveredByParam && deliveredByParam !== 'all') {
      where.deliveredByUserId = deliveredByParam === 'none' ? null : parsePositiveInt(deliveredByParam) ?? -1;
    }

    // Date filtering
    if (dateFilter === 'today') {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      where.createdAt = { gte: today };
    } else if (dateFilter === 'last7days') {
      const oneWeekAgo = new Date();
      oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
      where.createdAt = { gte: oneWeekAgo };
    } else if (dateFilter === 'last30days') {
      const oneMonthAgo = new Date();
      oneMonthAgo.setDate(oneMonthAgo.getDate() - 30);
      where.createdAt = { gte: oneMonthAgo };
    } else if (startDate && endDate) {
      where.createdAt = {
        gte: new Date(startDate.toString()),
        lte: new Date(endDate.toString())
      };
    }

    if (!hasPagination && !hasExplicitDateFilter) {
      const recentDate = new Date();
      recentDate.setDate(recentDate.getDate() - DEFAULT_UNPAGINATED_DAYS);
      where.createdAt = { gte: recentDate };
    }

    // Pagination
    const requestedPage = page ? parseInt(page.toString(), 10) : 1;
    const pageNum = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const requestedLimit = limit ? parseInt(limit.toString(), 10) : undefined;
    const hasExplicitLimit = Boolean(
      requestedLimit && Number.isFinite(requestedLimit) && requestedLimit > 0
    );
    const fallbackLimit = hasPagination ? DEFAULT_PAGINATED_LIMIT : DEFAULT_UNPAGINATED_LIMIT;
    const safeRequestedLimit = hasExplicitLimit ? requestedLimit! : fallbackLimit;
    const limitNum = hasPagination
      ? Math.min(safeRequestedLimit, MAX_PAGINATED_LIMIT)
      : hasExplicitLimit
        ? Math.min(safeRequestedLimit, DEFAULT_UNPAGINATED_LIMIT)
        : hasExplicitDateFilter
          ? undefined
          : DEFAULT_UNPAGINATED_LIMIT;
    const skip = hasPagination && limitNum != null ? (pageNum - 1) * limitNum : 0;

    const scopedWhere = { AND: [accessWhere, where] };

    // Only compute counts for paginated responses to avoid extra DB load
    const total = hasPagination ? await prisma.order.count({ where: scopedWhere }) : 0;

    const orders = await prisma.order.findMany({
      where: scopedWhere,
      skip,
      take: limitNum,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        deliveredBy: { select: { id: true, name: true } },
        assignedLivreur: { select: { id: true, name: true } },
        deliveryService: {
          select: {
            id: true,
            name: true,
            cities: true,
            fulfillmentMode: true,
          }
        },
        orderItems: {
          include: {
            variant: {
              include: {
                product: true,
                size: true
              }
            }
          }
        },
        pillowItems: {
          include: {
            pillow: true
          }
        },
        location: { select: orderLocationSelect },
        confirmationUser: {
          select: {
            id: true,
            name: true,
            phone: true,
            email: true,
            linkedSalesUser: {
              select: {
                id: true,
                name: true,
                email: true
              }
            }
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const returnedHints = await loadLastReturnedAttemptMap(
      prisma,
      orders.map((o) => o.id)
    );
    
    // Parse cities from JSON string and format the response
    const formattedOrders = orders.map(order => {
      let deliveryService = null;
      
      if (order.deliveryService) {
        try {
          deliveryService = {
            ...order.deliveryService,
            cities: JSON.parse(order.deliveryService.cities)
          };
        } catch (e) {
          console.error(`Error parsing cities for delivery service ${order.deliveryService.id}:`, e);
          // Fallback to empty array or raw string if parsing fails
          deliveryService = {
            ...order.deliveryService,
            cities: []
          };
        }
      }

      return withLastReturnedAttempt(
        {
          ...order,
          salesman: order.user,
          deliveryService,
          cities: order.city ? [order.city] : [],
          // Format order items
          items: order.orderItems.map(item => ({
            id: item.id,
            productId: item.variant.productId,
            variantId: item.variantId,
            product: item.variant.product,
            variant: item.variant,
            price: item.price,
            quantity: item.quantity
          })),
          pillowItems: order.pillowItems.map((pi: any) => ({
            id: pi.id,
            pillowId: pi.pillowId,
            pillowName: pi.pillow?.name,
            quantity: pi.quantity,
            price: pi.price
          })),
          confirmationUser: order.confirmationUser
        },
        returnedHints.get(order.id)
      );
    });
    
    // Return paginated response if page is provided
    if (hasPagination) {
      const pageSize = limitNum ?? DEFAULT_PAGINATED_LIMIT;
      res.json({
        data: formattedOrders,
        meta: {
          total,
          page: pageNum,
          limit: pageSize,
          totalPages: Math.ceil(total / pageSize)
        }
      });
    } else {
      // Backward compatibility
      res.json(formattedOrders);
    }
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// Create new order
router.post('/', authMiddleware, async (req, res) => {
  try {
    try {
      denyLivreurMutation(req.user!);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const { customerName, address, phone, totalAmount, items, deliveryServiceId, city, confirmationUserId, note, trackingCode, pillowItems, locationId: locationIdRaw } = req.body;
    console.log('Creating order for customer:', customerName);
    console.log('Items:', items);
    console.log('Delivery Service:', deliveryServiceId);
    console.log('City:', city);
    console.log('Confirmation User:', confirmationUserId);
    console.log('Note:', note);
    console.log('Tracking Code:', trackingCode);
    console.log('Pillow items:', pillowItems);
    let calculatedTotal = new Prisma.Decimal(0);
    let calculatedCommission = new Prisma.Decimal(0);
    const orderItems: any[] = [];
    const orderPillowItems: any[] = [];
    // Get commission settings
    const commissionSettings = await prisma.commissionSettings.findFirst();
    
    // Validate stock for each item
    for (const item of items) {
      const variant = await prisma.productVariant.findUnique({
        where: { id: item.variantId },
        include: { 
          product: true,
          size: true
        }
      });
      
      if (!variant) {
        return res.status(400).json({ error: `Variant ${item.variantId} not found` });
      }
      
      if (variant.stock < item.quantity) {
        return res.status(400).json({ 
          error: `Insufficient stock for ${variant.product.name} - ${variant.name}. Available: ${variant.stock}, Requested: ${item.quantity}` 
        });
      }
      
      const itemTotal = new Prisma.Decimal(variant.price).mul(new Prisma.Decimal(item.quantity));
      calculatedTotal = calculatedTotal.add(itemTotal);
      
      // Calculate commission based on variant's commission rate or settings
      if (variant.commission) {
        const itemCommission = new Prisma.Decimal(variant.commission).mul(new Prisma.Decimal(item.quantity));
        calculatedCommission = calculatedCommission.add(itemCommission);
      } else if (commissionSettings) {
        if (commissionSettings.useFixedAmount && commissionSettings.defaultFixedAmount) {
          calculatedCommission = calculatedCommission.add(new Prisma.Decimal(commissionSettings.defaultFixedAmount));
        } else {
          const itemCommission = itemTotal.mul(new Prisma.Decimal(commissionSettings.defaultRate).div(100));
          calculatedCommission = calculatedCommission.add(itemCommission);
        }
      }
      
      orderItems.push({
        variantId: item.variantId,
        quantity: item.quantity,
        price: variant.price
      });
    }

    if (Array.isArray(pillowItems) && pillowItems.length > 0) {
      for (const row of pillowItems) {
        const pillowId = Number(row?.pillowId);
        const qty = Number(row?.quantity);
        if (!Number.isInteger(pillowId) || pillowId <= 0) {
          return res.status(400).json({ error: `Invalid pillowId` });
        }
        if (!Number.isInteger(qty) || qty <= 0) {
          return res.status(400).json({ error: `Invalid pillow quantity` });
        }

        const pillow = await prisma.pillow.findUnique({ where: { id: pillowId } });
        if (!pillow) {
          return res.status(400).json({ error: `Pillow ${pillowId} not found` });
        }
        if (pillow.stock < qty) {
          return res.status(400).json({
            error: `Insufficient pillow stock for ${pillow.name}. Available: ${pillow.stock}, Requested: ${qty}`,
          });
        }

        orderPillowItems.push({
          pillowId,
          quantity: qty,
          price: pillow.price,
        });
      }
    }
    const hasManualTotal = totalAmount !== undefined && totalAmount !== null && String(totalAmount).trim() !== '';

    const parsedDeliveryServiceId = parseInt(deliveryServiceId);
    if (req.user!.role === UserRole.SUIVI) {
      try {
        await assertSuiviDeliveryServiceAccess(req.user!, parsedDeliveryServiceId);
      } catch (error) {
        if (error instanceof OrderAccessError) {
          return res.status(403).json({ error: error.message });
        }
        throw error;
      }
    }

    let sellerUserId: number;
    try {
      sellerUserId = await resolveOrderSellerUserId(req.user!);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const finalTotal = hasManualTotal ? new Prisma.Decimal(totalAmount) : calculatedTotal;
    const resolvedConfirmationUserId = confirmationUserId
      ? parseInt(confirmationUserId)
      : null;

    let resolvedLocationId: number | null = null;
    try {
      resolvedLocationId = await resolveOptionalSellableLocationId(prisma, locationIdRaw);
    } catch (error) {
      const mapped = orderLocationErrorToHttp(error);
      if (mapped) return res.status(mapped.status).json(mapped.body);
      throw error;
    }

    const inventoryMode = await getInventoryMode(prisma);
    if (inventoryMode === 'INVENTORY' && orderPillowItems.length > 0 && !resolvedLocationId) {
      return res.status(400).json({
        error: 'A sellable fulfillment location is required when inventory mode is active',
        code: 'INVENTORY_LOCATION_REQUIRED',
      });
    }
    
    // Create order + optional INVENTORY reservation in one transaction (TASK 14.1)
    const order = await prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
      data: {
        userId: sellerUserId,
        enteredByUserId: req.user!.role === UserRole.SUIVI ? req.user!.id : null,
        customerName,
        address,
        phone,
        city,
        deliveryServiceId: parsedDeliveryServiceId,
        totalAmount: finalTotal,
        commission: calculatedCommission,
        status: 'PENDING',
        confirmationUserId: resolvedConfirmationUserId,
        note: note || null,
        trackingCode: trackingCode || null,
        locationId: resolvedLocationId,
        orderItems: {
          create: orderItems
        },
        ...(orderPillowItems.length
          ? {
              pillowItems: {
                create: orderPillowItems,
              },
            }
          : {})
      } as unknown as Prisma.OrderCreateInput,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true
          }
        },
        orderItems: {
          include: {
            variant: {
              include: {
                product: true,
                size: true
              }
            }
          }
        },
        pillowItems: {
          include: {
            pillow: true
          }
        },
        location: { select: orderLocationSelect },
        deliveryService: {
          select: {
            id: true,
            name: true,
            cities: true
          }
        },
        confirmationUser: {
          select: {
            id: true,
            name: true,
            phone: true,
            email: true,
            linkedSalesUser: {
              select: {
                id: true,
                name: true,
                email: true
              }
            }
          }
        }
      }
    });

      if (inventoryMode === 'INVENTORY' && orderPillowItems.length > 0) {
        const consolidated = new Map<number, number>();
        for (const pi of orderPillowItems) {
          consolidated.set(pi.pillowId, (consolidated.get(pi.pillowId) || 0) + pi.quantity);
        }
        await orderAccessoryInventory.reserveMattressOrderInTx(tx, {
          orderId: created.id,
          locationId: resolvedLocationId,
          lines: Array.from(consolidated.entries()).map(([pillowId, quantity]) => ({
            pillowId,
            quantity,
          })),
          userId: req.user!.id,
        });
      }

      return created;
    });
    
    // Log activity
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_CREATE',
        description: `New order #${order.id} created for ${customerName}`,
        details: JSON.stringify({
          orderId: order.id,
          customerName,
          totalAmount: finalTotal,
          itemCount: orderItems.length
        })
      }
    });
    
    console.log('Order created successfully:', order.id);
    
    // Format the response
    const formattedOrder = {
      ...order,
      salesman: order.user,
      cities: order.city ? [order.city] : [],
      deliveryService: order.deliveryService ? {
        ...order.deliveryService,
        cities: JSON.parse(order.deliveryService.cities)
      } : null,
      items: order.orderItems.map(item => ({
        id: item.id,
        productId: item.variant.productId,
        variantId: item.variantId,
        product: item.variant.product,
        variant: item.variant,
        price: item.price,
        quantity: item.quantity
      })),
      pillowItems: order.pillowItems?.map((pi: any) => ({
        id: pi.id,
        pillowId: pi.pillowId,
        pillowName: pi.pillow?.name,
        quantity: pi.quantity,
        price: pi.price
      })) || [],
      confirmationUser: order.confirmationUser
    };
    
    res.status(201).json(formattedOrder);
  } catch (error) {
    const locErr = orderLocationErrorToHttp(error);
    if (locErr) return res.status(locErr.status).json(locErr.body);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('Error creating order:', error);
    res.status(400).json({ error: 'Failed to create order' });
  }
});

/**
 * Duplicate an order N times (default 1).
 * Copies customer, address, phone, city, delivery, note, items, supplements, location.
 * New orders are always PENDING with no tracking code.
 */
router.post('/:id/duplicate', authMiddleware, async (req, res) => {
  try {
    try {
      denyLivreurMutation(req.user!);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const orderId = parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'Invalid order id' });
    }

    const rawCount = req.body?.count;
    const count =
      rawCount === undefined || rawCount === null || rawCount === ''
        ? 1
        : parseInt(String(rawCount), 10);
    if (!Number.isInteger(count) || count < 1) {
      return res.status(400).json({ error: 'Count must be an integer >= 1' });
    }
    if (count > 20) {
      return res.status(400).json({ error: 'Count cannot exceed 20' });
    }

    const source = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        orderItems: true,
        pillowItems: true,
      },
    });

    if (!source) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const scopedDeliveryServiceIds = await getUserDeliveryServiceIds(req.user!.id);
    try {
      assertCanAccessOrder(req.user!, source, scopedDeliveryServiceIds);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    if (source.orderItems.length === 0 && source.pillowItems.length === 0) {
      return res.status(400).json({ error: 'Cannot duplicate an order with no items' });
    }

    if (source.deliveryServiceId) {
      try {
        await assertSuiviDeliveryServiceAccess(req.user!, source.deliveryServiceId);
      } catch (error) {
        if (error instanceof OrderAccessError) {
          return res.status(403).json({ error: error.message });
        }
        throw error;
      }
    }

    // Stock check for mattress variants (PENDING does not deduct, but block obvious shortages)
    for (const item of source.orderItems) {
      const variant = await prisma.productVariant.findUnique({
        where: { id: item.variantId },
        include: { product: true },
      });
      if (!variant) {
        return res.status(400).json({ error: `Variant ${item.variantId} not found` });
      }
      const needed = item.quantity * count;
      if (variant.stock < needed) {
        return res.status(400).json({
          error: `Insufficient stock for ${variant.product.name} - ${variant.name}. Available: ${variant.stock}, Needed for ${count} order(s): ${needed}`,
        });
      }
    }

    const inventoryMode = await getInventoryMode(prisma);
    if (inventoryMode !== 'INVENTORY') {
      for (const pi of source.pillowItems) {
        const pillow = await prisma.pillow.findUnique({ where: { id: pi.pillowId } });
        if (!pillow) {
          return res.status(400).json({ error: `Pillow ${pi.pillowId} not found` });
        }
        const needed = pi.quantity * count;
        if (pillow.stock < needed) {
          return res.status(400).json({
            error: `Insufficient pillow stock for ${pillow.name}. Available: ${pillow.stock}, Needed for ${count} order(s): ${needed}`,
          });
        }
      }
    } else if (source.pillowItems.length > 0 && !source.locationId) {
      return res.status(400).json({
        error: 'Source order has no fulfillment location; cannot duplicate accessories in inventory mode',
        code: 'INVENTORY_LOCATION_REQUIRED',
      });
    }

    let sellerUserId: number;
    if (req.user!.role === UserRole.ADMIN) {
      // Keep original salesman ownership when admin duplicates
      sellerUserId = source.userId;
    } else if (req.user!.role === UserRole.SALES) {
      sellerUserId = req.user!.id;
    } else {
      try {
        sellerUserId = await resolveOrderSellerUserId(req.user!);
      } catch (error) {
        if (error instanceof OrderAccessError) {
          return res.status(403).json({ error: error.message });
        }
        throw error;
      }
    }

    const orderItemsData = source.orderItems.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
      price: item.price,
    }));
    const pillowItemsData = source.pillowItems.map((pi) => ({
      pillowId: pi.pillowId,
      quantity: pi.quantity,
      price: pi.price,
    }));

    const createdOrders = await prisma.$transaction(async (tx) => {
      const created: Array<{ id: number }> = [];

      for (let i = 0; i < count; i++) {
        const order = await tx.order.create({
          data: {
            userId: sellerUserId,
            enteredByUserId: req.user!.role === UserRole.SUIVI ? req.user!.id : null,
            customerName: source.customerName,
            address: source.address,
            phone: source.phone,
            city: source.city,
            deliveryServiceId: source.deliveryServiceId,
            totalAmount: source.totalAmount,
            commission: source.commission,
            status: 'PENDING',
            confirmationUserId: source.confirmationUserId,
            note: source.note,
            trackingCode: null,
            locationId: source.locationId,
            orderItems: { create: orderItemsData },
            ...(pillowItemsData.length
              ? { pillowItems: { create: pillowItemsData } }
              : {}),
          } as unknown as Prisma.OrderCreateInput,
          select: { id: true },
        });

        if (inventoryMode === 'INVENTORY' && pillowItemsData.length > 0) {
          const consolidated = new Map<number, number>();
          for (const pi of pillowItemsData) {
            consolidated.set(pi.pillowId, (consolidated.get(pi.pillowId) || 0) + pi.quantity);
          }
          await orderAccessoryInventory.reserveMattressOrderInTx(tx, {
            orderId: order.id,
            locationId: source.locationId,
            lines: Array.from(consolidated.entries()).map(([pillowId, quantity]) => ({
              pillowId,
              quantity,
            })),
            userId: req.user!.id,
          });
        }

        created.push(order);
      }

      return created;
    });

    const newIds = createdOrders.map((o) => o.id);

    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_CREATE',
        description: `Duplicated order #${orderId} → ${count} new order(s): ${newIds.map((id) => `#${id}`).join(', ')}`,
        details: JSON.stringify({
          sourceOrderId: orderId,
          count,
          newOrderIds: newIds,
        }),
      },
    });

    res.status(201).json({
      sourceOrderId: orderId,
      count: newIds.length,
      orders: createdOrders,
      message: `Created ${newIds.length} duplicate order(s)`,
    });
  } catch (error) {
    const locErr = orderLocationErrorToHttp(error);
    if (locErr) return res.status(locErr.status).json(locErr.body);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('Error duplicating order:', error);
    res.status(400).json({
      error: (error as Error).message || 'Failed to duplicate order',
    });
  }
});

// Update order status
router.patch('/:id/status', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const {
      status: newStatus,
      note,
      livreurNote,
      trackingCode,
      reportedUntil,
      reportReason,
      deliveredByUserId: rawDeliveredByUserId,
      assignedLivreurId: rawAssignedLivreurId,
      restoreReason: rawRestoreReason,
    } = req.body;
    
    console.log(`Updating order ${id} to status ${newStatus}`);
    console.log('Note:', note);
    console.log('Tracking Code:', trackingCode);
    
    // Get current order
    const currentOrder = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: {
        orderItems: {
          include: {
            variant: {
              include: {
                product: true,
                size: true
              }
            }
          }
        },
        pillowItems: {
          include: {
            pillow: true
          }
        }
      }
    });
    
    if (!currentOrder) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const oldStatus = currentOrder.status;

    const scopedDeliveryServiceIds =
      req.user!.role === UserRole.LIVREUR || req.user!.role === UserRole.SUIVI
        ? await getUserDeliveryServiceIds(req.user!.id)
        : [];

    try {
      assertCanAccessOrder(req.user!, currentOrder, scopedDeliveryServiceIds);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    let reportPatch: ReportPatch;
    try {
      reportPatch = resolveReportPatch(oldStatus, newStatus, { reportedUntil, reportReason });
    } catch (error) {
      if (error instanceof ReportDateError) {
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }
    const isReportChange = Object.keys(reportPatch.data).length > 0;

    const isLivreur = req.user!.role === UserRole.LIVREUR;
    const livreurNoteInput = livreurNote !== undefined ? livreurNote : note;

    if (isLivreur) {
      if (trackingCode !== undefined && trackingCode !== currentOrder.trackingCode) {
        return res.status(403).json({ error: 'Livreur cannot update tracking code' });
      }

      const isStatusChange = Boolean(newStatus && newStatus !== oldStatus);
      const isNoteChange =
        livreurNoteInput !== undefined && livreurNoteInput !== (currentOrder.livreurNote ?? '');

      if (!isStatusChange && !isNoteChange && !isReportChange) {
        return res.status(400).json({ error: 'No changes to save' });
      }

      if (isStatusChange) {
        try {
          assertLivreurStatusTransition(oldStatus, newStatus);
        } catch (error) {
          if (error instanceof OrderAccessError) {
            return res.status(403).json({ error: error.message });
          }
          throw error;
        }
      }
    }

    if (req.user!.role === UserRole.SUIVI) {
      const isStatusChange = Boolean(newStatus && newStatus !== oldStatus);
      const isNoteChange = note !== undefined && note !== (currentOrder.note ?? '');
      const isTrackingChange =
        trackingCode !== undefined && trackingCode !== (currentOrder.trackingCode ?? '');

      if (!isStatusChange && !isNoteChange && !isTrackingChange && !isReportChange) {
        return res.status(400).json({ error: 'No changes to save' });
      }

      if (isStatusChange) {
        try {
          assertSuiviStatusTransition(oldStatus, newStatus);
        } catch (error) {
          if (error instanceof OrderAccessError) {
            return res.status(403).json({ error: error.message });
          }
          throw error;
        }

        if (newStatus === OrderStatus.IN_PROCESS) {
          const code = trackingCode ?? currentOrder.trackingCode;
          if (!code || !String(code).trim()) {
            return res.status(400).json({ error: 'Tracking code is required when setting status to IN_PROCESS' });
          }
        }
      } else if (isTrackingChange && oldStatus !== OrderStatus.IN_PROCESS) {
        return res.status(403).json({ error: 'Tracking code can only be edited when order is IN_PROCESS' });
      }
    }

    // PENDING / REPORTED never reserved stock — RETURNED is invalid from them
    if (
      newStatus &&
      newStatus !== oldStatus &&
      isOpenOrderStatus(oldStatus) &&
      newStatus === OrderStatus.RETURNED
    ) {
      return res.status(400).json({
        error: `Cannot set RETURNED from ${oldStatus} — stock was never reserved`,
      });
    }

    // SoftSleep EXPEDIE permission gates
    let resolvedAssignedLivreurId: number | null = null;
    let softSleepAction: 'DISPATCH' | 'TAKE' | 'DELIVER' | 'RESTORE' | null = null;

    if (newStatus && newStatus !== oldStatus) {
      if (newStatus === OrderStatus.EXPEDIE) {
        if (req.user!.role === UserRole.SUIVI || req.user!.role === UserRole.SALES) {
          return res.status(403).json({ error: 'Only Admin or Livreur can set status to EXPEDIE' });
        }
        if (!isOpenOrderStatus(oldStatus) && oldStatus !== OrderStatus.RETURNED) {
          return res.status(400).json({ error: 'Can only Expédier from PENDING, REPORTED, or RETURNED' });
        }

        try {
          if (isLivreur) {
            softSleepAction = 'TAKE';
            resolvedAssignedLivreurId = req.user!.id;
          } else if (req.user!.role === UserRole.ADMIN) {
            softSleepAction = 'DISPATCH';
            resolvedAssignedLivreurId = parseAssignedLivreurId(rawAssignedLivreurId);
            if (!resolvedAssignedLivreurId) {
              return res.status(400).json({
                error: 'assignedLivreurId is required to Expédier',
                code: 'ASSIGNED_LIVREUR_REQUIRED',
              });
            }
          } else {
            return res.status(403).json({ error: 'Not allowed to set EXPEDIE' });
          }
          if (!resolvedAssignedLivreurId) {
            return res.status(400).json({
              error: 'assignedLivreurId is required to Expédier',
              code: 'ASSIGNED_LIVREUR_REQUIRED',
            });
          }
          await assertSoftSleepLivreurForOrder(prisma, currentOrder, resolvedAssignedLivreurId);
        } catch (error) {
          const mapped = softSleepErrorToHttp(error);
          if (mapped) return res.status(mapped.status).json(mapped.body);
          throw error;
        }
      }

      if (oldStatus === OrderStatus.EXPEDIE && newStatus === OrderStatus.PENDING) {
        if (req.user!.role !== UserRole.ADMIN) {
          return res.status(403).json({ error: 'Only Admin can restore Expédié orders to Pending' });
        }
        softSleepAction = 'RESTORE';
        const motif =
          typeof rawRestoreReason === 'string' ? rawRestoreReason.trim() : '';
        if (!motif) {
          return res.status(400).json({
            error: 'Le motif est obligatoire pour remettre une commande Expédié en Pending',
            code: 'RESTORE_REASON_REQUIRED',
          });
        }
        if (motif.length > 1000) {
          return res.status(400).json({
            error: 'Le motif est trop long (max 1000 caractères)',
            code: 'RESTORE_REASON_TOO_LONG',
          });
        }
      }

      if (oldStatus === OrderStatus.EXPEDIE && newStatus === OrderStatus.DELIVERED) {
        softSleepAction = 'DELIVER';
        if (isLivreur && currentOrder.assignedLivreurId !== req.user!.id) {
          return res.status(403).json({ error: 'You can only deliver orders assigned to you' });
        }
      }

      if (oldStatus === OrderStatus.EXPEDIE && newStatus !== OrderStatus.PENDING && newStatus !== OrderStatus.DELIVERED) {
        return res.status(400).json({
          error: 'From EXPEDIE, only DELIVERED or PENDING (admin restore) are allowed',
        });
      }
    }
    
    console.log(`Current status: ${oldStatus}, New status: ${newStatus}`);
    
    const statusUnchanged = !newStatus || newStatus === oldStatus;
    const noteUnchanged = isLivreur
      ? livreurNoteInput === undefined || livreurNoteInput === (currentOrder.livreurNote ?? '')
      : note === undefined || note === (currentOrder.note ?? '');
    const trackingUnchanged = trackingCode === undefined || trackingCode === currentOrder.trackingCode;

    if (statusUnchanged && noteUnchanged && trackingUnchanged && !isReportChange) {
      return res.json(currentOrder);
    }

    let deliveredByPatch: { deliveredByUserId?: number | null } = {};
    let assignmentPatch: { assignedLivreurId?: number | null } = {};

    if (!statusUnchanged) {
      if (newStatus === OrderStatus.EXPEDIE && resolvedAssignedLivreurId) {
        assignmentPatch = { assignedLivreurId: resolvedAssignedLivreurId };
      } else if (oldStatus === OrderStatus.EXPEDIE && (newStatus === OrderStatus.PENDING || newStatus === OrderStatus.DELIVERED)) {
        assignmentPatch = { assignedLivreurId: null };
      }

      if (newStatus === OrderStatus.DELIVERED) {
        try {
          if (oldStatus === OrderStatus.EXPEDIE && currentOrder.assignedLivreurId) {
            // SoftSleep: credit the livreur who had the order on route (admin may override).
            const override = parseDeliveredByUserId(rawDeliveredByUserId);
            deliveredByPatch = {
              deliveredByUserId: override ?? currentOrder.assignedLivreurId,
            };
            if (deliveredByPatch.deliveredByUserId) {
              await assertValidDeliveredByChoice(
                prisma,
                currentOrder.deliveryServiceId,
                deliveredByPatch.deliveredByUserId
              );
            }
          } else {
            deliveredByPatch = {
              deliveredByUserId: await resolveDeliveredByOnDeliver(
                prisma,
                req.user!,
                currentOrder.deliveryServiceId,
                parseDeliveredByUserId(rawDeliveredByUserId)
              ),
            };
          }
        } catch (error) {
          const mapped = deliveredByErrorToHttp(error);
          if (mapped) return res.status(mapped.status).json(mapped.body);
          throw error;
        }
      } else if (oldStatus === OrderStatus.DELIVERED) {
        deliveredByPatch = { deliveredByUserId: null };
      }
    }
    
    // Update order status and note
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const statusTimestamps = orderStatusTimestampPatch(oldStatus, newStatus, currentOrder);
      // Guard on the old status so two concurrent status changes cannot both apply.
      const order = await tx.order.update({
        where: statusUnchanged ? { id: parseInt(id) } : { id: parseInt(id), status: oldStatus },
        data: { 
          ...deliveredByPatch,
          ...assignmentPatch,
          ...(newStatus && { status: newStatus }),
          ...(livreurNoteInput !== undefined && isLivreur ? { livreurNote: livreurNoteInput } : {}),
          ...(note !== undefined && !isLivreur ? { note } : {}),
          ...(trackingCode !== undefined && { trackingCode }),
          ...statusTimestamps,
          ...reportPatch.data,
        },
        include: {
          orderItems: {
            include: {
              variant: {
                include: {
                  product: true,
                  size: true
                }
              }
            }
          },
          pillowItems: {
            include: {
              pillow: true
            }
          },
          deliveredBy: { select: { id: true, name: true } },
          assignedLivreur: { select: { id: true, name: true } },
        }
      });

      // Accessory stock: LEGACY uses Pillow.stock deltas below.
      // INVENTORY uses ReservationService via OrderAccessoryInventory (same transaction).
      const inventoryMode = await getInventoryMode(tx);
      const skipLegacyAccessoryStock = inventoryMode === 'INVENTORY';

      if (!skipLegacyAccessoryStock && newStatus && oldStatus !== newStatus) {
        await cutoverFreeze.assertNotFrozen(tx, 'legacy order accessory stock');
        const gate = await legacyTransitions.gateInventoryAffectingChange(
          'ORDER',
          parseInt(id),
          (order.pillowItems || []).length > 0
        );
        if (gate === 'SKIP_INVENTORY') {
          // CLOSED_UNDER_LEGACY — do not mutate accessory Pillow.stock again
        }
      }

      const applyPillowStockChange = async (pillowId: number, delta: number, reason: string, type: any) => {
        if (skipLegacyAccessoryStock) return;
        const gate = await legacyTransitions.gateInventoryAffectingChange(
          'ORDER',
          parseInt(id),
          true
        );
        if (gate === 'SKIP_INVENTORY') return;
        const locked = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
          SELECT id, stock FROM Pillow WHERE id = ${pillowId} FOR UPDATE
        `;
        const pillow = locked[0];
        if (!pillow) return;
        const previousStock = pillow.stock;
        const newStock = previousStock + delta;
        if (newStock < 0) throw new Error('Insufficient pillow stock');

        await tx.pillow.update({
          where: { id: pillowId },
          data: { stock: newStock }
        });

        await tx.pillowStockHistory.create({
          data: {
            pillowId,
            quantity: delta,
            type,
            reason,
            previousStock,
            newStock,
            userId: req.user!.id
          }
        });
      };

      // Only handle stock updates if status has changed
      if (newStatus && oldStatus !== newStatus) {
        // Handle stock updates based on status change
        if (isOpenOrderStatus(oldStatus) && isStockDeductedStatus(newStatus)) {
          // Decrease stock when order moves to IN_PROCESS or DELIVERED
          for (const item of order.orderItems) {
            const previousStock = item.variant.stock;
            const newStock = previousStock - item.quantity;
            
            // Update variant stock
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: newStock }
            });

            // Create stock history record
            await tx.stockHistory.create({
              data: {
                variantId: item.variantId,
                quantity: -item.quantity,
                type: 'ORDER',
                reason: `Order #${order.id} moved to ${newStatus}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }

          for (const pi of order.pillowItems || []) {
            await applyPillowStockChange(
              pi.pillowId,
              -pi.quantity,
              `Mattress order #${order.id} moved to ${newStatus}`,
              'OUTGOING'
            );
          }
        } else if (isStockDeductedStatus(oldStatus) && isOpenOrderStatus(newStatus)) {
          // Increase stock (Restore) when order moves back to PENDING / REPORTED (Cancellation/Hold)
          for (const item of order.orderItems) {
            const previousStock = item.variant.stock;
            const newStock = previousStock + item.quantity;
            
            // Update variant stock
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: newStock }
            });

            // Create stock history record
            await tx.stockHistory.create({
              data: {
                variantId: item.variantId,
                quantity: item.quantity,
                type: 'RETURN', // Using RETURN type as it's returning to stock
                reason: `Order #${order.id} reverted to ${newStatus} from ${oldStatus}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }

          for (const pi of order.pillowItems || []) {
            await applyPillowStockChange(
              pi.pillowId,
              pi.quantity,
              `Mattress order #${order.id} reverted to ${newStatus} from ${oldStatus}`,
              'ADJUSTMENT'
            );
          }
        } else if (newStatus === 'RETURNED') {
          // Increase stock when order is returned (from any status)
          for (const item of order.orderItems) {
            const previousStock = item.variant.stock;
            const newStock = previousStock + item.quantity;
            
            // Update variant stock
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: newStock }
            });

            // Create stock history record
            await tx.stockHistory.create({
              data: {
                variantId: item.variantId,
                quantity: item.quantity,
                type: 'RETURN',
                reason: `Order #${order.id} returned from ${oldStatus}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }

          for (const pi of order.pillowItems || []) {
            await applyPillowStockChange(
              pi.pillowId,
              pi.quantity,
              `Mattress order #${order.id} returned from ${oldStatus}`,
              'ADJUSTMENT'
            );
          }
        } else if (
          oldStatus === 'RETURNED' &&
          (newStatus === 'IN_PROCESS' || newStatus === 'EXPEDIE' || newStatus === 'DELIVERED')
        ) {
          // Decrease stock again if order is reprocessed after return
          for (const item of order.orderItems) {
            const previousStock = item.variant.stock;
            const newStock = previousStock - item.quantity;
            
            // Update variant stock
            await tx.productVariant.update({
              where: { id: item.variantId },
              data: { stock: newStock }
            });

            // Create stock history record
            await tx.stockHistory.create({
              data: {
                variantId: item.variantId,
                quantity: -item.quantity,
                type: 'ORDER',
                reason: `Order #${order.id} reprocessed after return to ${newStatus}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }

          for (const pi of order.pillowItems || []) {
            await applyPillowStockChange(
              pi.pillowId,
              -pi.quantity,
              `Mattress order #${order.id} reprocessed after return to ${newStatus}`,
              'OUTGOING'
            );
          }
        }

        // INVENTORY accessory reservation effects — same transaction as status/mattress
        if (skipLegacyAccessoryStock) {
          await orderAccessoryInventory.onStatusChangeInTx(tx, {
            source: 'ORDER',
            orderId: parseInt(id),
            oldStatus: oldStatus!,
            newStatus,
            userId: req.user!.id,
            hasAccessoryLines: (order.pillowItems || []).length > 0,
          });
        }
      }

      if (reportPatch.followUp) {
        await tx.orderFollowUp.create({
          data: { orderId: order.id, content: reportPatch.followUp, userId: req.user!.id },
        });
      }

      // SoftSleep delivery attempts (independent of Amana parcel tracking).
      // Also write OrderFollowUp so history is visible in Order Management Suivi.
      if (softSleepAction === 'DISPATCH' || softSleepAction === 'TAKE') {
        if (!resolvedAssignedLivreurId) {
          throw new Error('assignedLivreurId missing for SoftSleep dispatch');
        }
        await createInProgressAttempt(tx, {
          orderId: order.id,
          livreurUserId: resolvedAssignedLivreurId,
          startedByUserId: req.user!.id,
        });
        const livreur = await tx.user.findUnique({
          where: { id: resolvedAssignedLivreurId },
          select: { name: true },
        });
        const who = livreur?.name ?? `#${resolvedAssignedLivreurId}`;
        await tx.orderFollowUp.create({
          data: {
            orderId: order.id,
            userId: req.user!.id,
            content:
              softSleepAction === 'TAKE'
                ? `Expédié — prise par ${who}`
                : `Expédié — assigné à ${who}`,
          },
        });
      } else if (softSleepAction === 'DELIVER') {
        await closeInProgressAttempt(tx, {
          orderId: order.id,
          endedByUserId: req.user!.id,
          result: DeliveryAttemptResult.DELIVERED,
        });
        await tx.orderFollowUp.create({
          data: {
            orderId: order.id,
            userId: req.user!.id,
            content: 'Livré (SoftSleep) — tentative clôturée',
          },
        });
      } else if (softSleepAction === 'RESTORE') {
        const motif = String(rawRestoreReason ?? '').trim();
        await closeInProgressAttempt(tx, {
          orderId: order.id,
          endedByUserId: req.user!.id,
          result: DeliveryAttemptResult.RETURNED_TO_PENDING,
          note: motif,
        });
        const livreurName = currentOrder.assignedLivreurId
          ? (
              await tx.user.findUnique({
                where: { id: currentOrder.assignedLivreurId },
                select: { name: true },
              })
            )?.name
          : null;
        await tx.orderFollowUp.create({
          data: {
            orderId: order.id,
            userId: req.user!.id,
            content: `Remis en Pending depuis Expédié${
              livreurName ? ` (était chez ${livreurName})` : ''
            } — Motif: ${motif}`,
          },
        });
      }

      // Amana Management: idempotent parcel tracking init (does not touch stock / Order.status).
      // SoftSleep EXPEDIE never creates Amana parcel rows.
      if (newStatus === OrderStatus.IN_PROCESS) {
        await amanaParcelTracking.ensureForOrderInTx(tx, {
          orderId: order.id,
          userId: req.user!.id,
        });
      }

      return order;
    });
      
    // Log activity
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: newStatus ? 'ORDER_STATUS_CHANGE' : 'ORDER_UPDATE',
        description: newStatus 
          ? `Order #${id} status changed from ${oldStatus} to ${newStatus}`
          : `Order #${id} updated`,
        details: JSON.stringify({
          orderId: id,
          oldStatus,
          newStatus,
          note,
          trackingCode,
          softSleepAction,
          ...deliveredByPatch,
          ...assignmentPatch,
        })
      }
    });

    const returnedHints = await loadLastReturnedAttemptMap(prisma, [updatedOrder.id]);
    res.json(withLastReturnedAttempt(updatedOrder, returnedHints.get(updatedOrder.id)));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
      return res.status(409).json({
        error: 'This order was just updated by someone else. Refresh and try again.',
        code: 'ORDER_STATUS_CONFLICT',
      });
    }
    console.error('Error updating order:', error);
    const softSleep = softSleepErrorToHttp(error);
    if (softSleep) return res.status(softSleep.status).json(softSleep.body);
    const cutover = cutoverErrorToHttp(error);
    if (cutover) return res.status(cutover.status).json(cutover.body);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    res.status(400).json({ error: 'Failed to update order' });
  }
});

/** SoftSleep delivery attempt history for an order (any role that can access the order). */
router.get('/:id/delivery-attempts', authMiddleware, async (req, res) => {
  try {
    const orderId = parseInt(req.params.id, 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'Invalid order id' });
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        userId: true,
        deliveryServiceId: true,
        status: true,
        deliveredByUserId: true,
        assignedLivreurId: true,
      },
    });
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const scopedDeliveryServiceIds =
      req.user!.role === UserRole.LIVREUR || req.user!.role === UserRole.SUIVI
        ? await getUserDeliveryServiceIds(req.user!.id)
        : [];

    try {
      assertCanAccessOrder(req.user!, order, scopedDeliveryServiceIds);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const attempts = await prisma.deliveryAttempt.findMany({
      where: { orderId },
      orderBy: { attemptNumber: 'desc' },
      include: {
        livreur: { select: { id: true, name: true } },
        startedBy: { select: { id: true, name: true } },
        endedBy: { select: { id: true, name: true } },
      },
    });

    res.json({ orderId, attempts });
  } catch (error) {
    console.error('Error fetching delivery attempts:', error);
    res.status(500).json({ error: 'Failed to fetch delivery attempts' });
  }
});

// Get single order
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    
    const order = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      include: {
        orderItems: {
          include: {
            variant: {
              include: {
                product: true,
                size: true
              }
            }
          }
        },
        pillowItems: {
          include: {
            pillow: true
          }
        },
        user: {
          select: {
            name: true,
            email: true
          }
        },
        deliveredBy: { select: { id: true, name: true } },
        deliveryService: {
          select: {
            id: true,
            name: true,
            cities: true
          }
        },
        confirmationUser: {
          select: {
            id: true,
            name: true,
            phone: true,
            email: true,
            linkedSalesUser: {
              select: {
                id: true,
                name: true,
                email: true
              }
            }
          }
        }
      }
    });
    
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const scopedDeliveryServiceIds =
      req.user!.role === UserRole.LIVREUR || req.user!.role === UserRole.SUIVI
        ? await getUserDeliveryServiceIds(req.user!.id)
        : [];

    try {
      assertCanAccessOrder(req.user!, order, scopedDeliveryServiceIds);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }
    
    console.log('Raw order data:', JSON.stringify(order, null, 2));
    console.log('Confirmation User in raw data:', order.confirmationUser);
    
    // Parse cities from JSON string and ensure deliveryServiceId is included
    const formattedOrder = {
      ...order,
      salesman: order.user,
      cities: order.city ? [order.city] : [],
      deliveryService: order.deliveryService ? {
        ...order.deliveryService,
        cities: JSON.parse(order.deliveryService.cities)
      } : null,
      items: order.orderItems.map(item => ({
        id: item.id,
        productId: item.variant.productId,
        variantId: item.variantId,
        product: item.variant.product,
        variant: item.variant,
        price: item.price,
        quantity: item.quantity
      })),
      pillowItems: order.pillowItems?.map((pi: any) => ({
        id: pi.id,
        pillowId: pi.pillowId,
        pillowName: pi.pillow?.name,
        quantity: pi.quantity,
        price: pi.price
      })) || [],
      confirmationUser: order.confirmationUser
    };
    
    console.log('Formatted order data:', JSON.stringify(formattedOrder, null, 2));
    console.log('Confirmation User in formatted data:', formattedOrder.confirmationUser);
    
    res.json(formattedOrder);
  } catch (error) {
    console.error('Error fetching order:', error);
    res.status(500).json({ error: 'Failed to fetch order' });
  }
});

// Update order payment status
router.patch('/:id/payment', authMiddleware, async (req, res) => {
  try {
    if (req.user!.role !== UserRole.ADMIN) {
      return res.status(403).json({ error: 'Only admins can change payment status' });
    }

    const { id } = req.params;
    const { isPaid } = req.body;
    
    const order = await prisma.order.update({
      where: { id: parseInt(id) },
      data: { isPaid: Boolean(isPaid) }
    });
    
    // Log activity
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_PAYMENT_UPDATE',
        description: `Payment status updated for order #${order.id} to ${isPaid ? 'Paid' : 'Not Paid'}`,
        details: JSON.stringify({
          orderId: order.id,
          isPaid,
          customerName: order.customerName
        })
      }
    });
    
    res.json(order);
  } catch (error) {
    console.error('Error updating payment status:', error);
    res.status(400).json({ error: 'Failed to update payment status' });
  }
});

// Update order delivery service and city
router.patch('/:id', authMiddleware, async (req, res) => {
  try {
    try {
      denyLivreurMutation(req.user!);
      denySuiviRestrictedMutation(req.user!);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const { id } = req.params;
    const { deliveryServiceId, city } = req.body;
    if (!deliveryServiceId && !city) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const existing = await prisma.order.findUnique({
      where: { id: parseInt(id) },
      select: { id: true, userId: true, deliveryServiceId: true },
    });
    if (!existing) {
      return res.status(404).json({ error: 'Order not found' });
    }
    try {
      assertCanAccessOrder(req.user!, existing, []);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    const updateData: Prisma.OrderUpdateInput = {};
    if (deliveryServiceId) {
      const nextServiceId = parseInt(deliveryServiceId);
      updateData.deliveryService = { connect: { id: nextServiceId } };
      if (nextServiceId !== existing.deliveryServiceId) {
        updateData.deliveredBy = { disconnect: true };
      }
    }
    if (city) updateData.city = city;
    const order = await prisma.order.update({
      where: { id: parseInt(id) },
      data: updateData,
      include: {
        orderItems: {
          include: {
            variant: {
              include: {
                product: true,
                size: true
              }
            }
          }
        },
        user: { select: { name: true, email: true } },
        deliveryService: { select: { id: true, name: true, cities: true } },
        confirmationUser: { select: { id: true, name: true, phone: true, email: true, linkedSalesUser: { select: { id: true, name: true, email: true } } } }
      }
    });
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_DELIVERY_UPDATE',
        description: `Order #${id} delivery service/city updated`,
        details: JSON.stringify({ orderId: id, deliveryServiceId, city })
      }
    });
    res.json(order);
  } catch (error) {
    console.error('Error updating order delivery service/city:', error);
    res.status(400).json({ error: 'Failed to update order delivery service/city' });
  }
});

// Full update order (Advanced Edit)
router.put('/:id/full', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      password,
      customerName, 
      phone, 
      address, 
      city, 
      deliveryServiceId, 
      items, 
      pillowItems,
      totalAmount,
      status,
      trackingCode,
      note,
      confirmationUserId,
      locationId: locationIdRaw,
    } = req.body;
    
    // Verify password (Static password check)
    const staticPassword = 'admin123456'; 
    if (password !== staticPassword) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user!.id }
    });

    if (!user || user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Only admins can perform full updates' });
    }

    const orderId = parseInt(id);

    // Get current order with items
    const currentOrder = await prisma.order.findUnique({
      where: { id: orderId },
      include: { orderItems: true, pillowItems: true }
    });

    if (!currentOrder) {
      return res.status(404).json({ error: 'Order not found' });
    }

    let reportPatch: ReportPatch;
    try {
      reportPatch = resolveReportPatch(currentOrder.status, status, {
        reportedUntil: req.body.reportedUntil,
        reportReason: req.body.reportReason,
      });
    } catch (error) {
      if (error instanceof ReportDateError) {
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }

    // Resolve confirmation user (admin may set / clear via Advanced Edit)
    let resolvedConfirmationUserId: number | null = currentOrder.confirmationUserId;
    if (confirmationUserId !== undefined) {
      if (
        confirmationUserId === null ||
        confirmationUserId === '' ||
        confirmationUserId === 'none'
      ) {
        resolvedConfirmationUserId = null;
      } else {
        const parsedCuId = parseInt(String(confirmationUserId), 10);
        if (!Number.isInteger(parsedCuId) || parsedCuId <= 0) {
          return res.status(400).json({ error: 'Invalid confirmation user id' });
        }
        const confirmationUser = await prisma.confirmationUser.findUnique({
          where: { id: parsedCuId },
          select: { id: true },
        });
        if (!confirmationUser) {
          return res.status(400).json({ error: 'Confirmation user not found' });
        }
        resolvedConfirmationUserId = parsedCuId;
      }
    }

    const nextDeliveryServiceId = deliveryServiceId ? parseInt(deliveryServiceId) : null;
    const nextStatus: OrderStatus = status || currentOrder.status;
    const requestedDeliveredBy = parseDeliveredByUserId(req.body.deliveredByUserId);
    let nextDeliveredByUserId: number | null = null;
    if (nextStatus === OrderStatus.DELIVERED) {
      const serviceChanged = nextDeliveryServiceId !== currentOrder.deliveryServiceId;
      const keepsCurrent =
        currentOrder.status === OrderStatus.DELIVERED &&
        !serviceChanged &&
        (requestedDeliveredBy === undefined || requestedDeliveredBy === currentOrder.deliveredByUserId);
      try {
        if (keepsCurrent) {
          nextDeliveredByUserId = currentOrder.deliveredByUserId;
        } else if (requestedDeliveredBy === null) {
          nextDeliveredByUserId = null;
        } else if (requestedDeliveredBy !== undefined) {
          await assertValidDeliveredByChoice(prisma, nextDeliveryServiceId, requestedDeliveredBy);
          nextDeliveredByUserId = requestedDeliveredBy;
        } else {
          nextDeliveredByUserId = await resolveDeliveredByOnDeliver(
            prisma,
            user,
            nextDeliveryServiceId,
            undefined
          );
        }
      } catch (error) {
        const mapped = deliveredByErrorToHttp(error);
        if (mapped) return res.status(mapped.status).json(mapped.body);
        throw error;
      }
    }

    // Transaction to handle everything safely
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const inventoryMode = await getInventoryMode(tx);
      const skipLegacyAccessoryStock = inventoryMode === 'INVENTORY';

      // 1. Revert stock changes from old items IF they were deducted
      // Stock is deducted if status was IN_PROCESS, EXPEDIE or DELIVERED
      const stockWasDeducted = isStockDeductedStatus(currentOrder.status);
      
      if (stockWasDeducted) {
        for (const item of currentOrder.orderItems) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { increment: item.quantity } }
          });
          
          // We don't log every single revert here to avoid spamming logs, 
          // but we could if strict auditing is needed.
        }

        // LEGACY only: restore accessory Pillow.stock. INVENTORY uses reservation reconcile below.
        if (!skipLegacyAccessoryStock) {
          for (const pi of currentOrder.pillowItems) {
            const locked = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
              SELECT id, stock FROM Pillow WHERE id = ${pi.pillowId} FOR UPDATE
            `;
            const pillow = locked[0];
            if (!pillow) continue;
            const previousStock = pillow.stock;
            const newStock = previousStock + pi.quantity;
            await tx.pillow.update({
              where: { id: pi.pillowId },
              data: { stock: newStock }
            });
            await tx.pillowStockHistory.create({
              data: {
                pillowId: pi.pillowId,
                quantity: pi.quantity,
                type: 'ADJUSTMENT',
                reason: `Advanced edit revert Order #${orderId}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }
        }
      }

      // 2. Delete old items
      await tx.orderItem.deleteMany({
        where: { orderId }
      });

      await tx.orderPillowItem.deleteMany({
        where: { orderId }
      });

      // 3. Prepare new items and calculate totals (if not provided)
      const newOrderItems = [];
      let calculatedTotal = new Prisma.Decimal(0);
      let calculatedPillowTotal = new Prisma.Decimal(0);
      let calculatedCommission = new Prisma.Decimal(0);
      const commissionSettings = await tx.commissionSettings.findFirst();

      for (const item of items) {
        const variant = await tx.productVariant.findUnique({
          where: { id: item.variantId },
          include: { product: true }
        });

        if (!variant) throw new Error(`Variant ${item.variantId} not found`);

        const quantity = parseInt(item.quantity);
        const price = new Prisma.Decimal(item.price || variant.price); // Allow price override or use variant price

        const itemTotal = price.mul(new Prisma.Decimal(quantity));
        calculatedTotal = calculatedTotal.add(itemTotal);

        // Commission logic (simplified)
        if (variant.commission) {
          calculatedCommission = calculatedCommission.add(new Prisma.Decimal(variant.commission).mul(new Prisma.Decimal(quantity)));
        } else if (commissionSettings) {
          if (commissionSettings.useFixedAmount && commissionSettings.defaultFixedAmount) {
             calculatedCommission = calculatedCommission.add(new Prisma.Decimal(commissionSettings.defaultFixedAmount));
          } else {
             calculatedCommission = calculatedCommission.add(itemTotal.mul(new Prisma.Decimal(commissionSettings.defaultRate).div(100)));
          }
        }

        newOrderItems.push({
          variantId: item.variantId,
          quantity: quantity,
          price: price
        });
      }

      // 4. Update Order
      const newPillowItems = [];
      if (Array.isArray(pillowItems)) {
        for (const item of pillowItems) {
          const pillowId = parseInt(item.pillowId);
          const quantity = parseInt(item.quantity);
          if (!Number.isInteger(pillowId) || pillowId <= 0) throw new Error('Invalid pillowId');
          if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Invalid pillow quantity');

          const pillow = await tx.pillow.findUnique({ where: { id: pillowId } });
          if (!pillow) throw new Error(`Pillow ${pillowId} not found`);

          const price = new Prisma.Decimal(item.price ?? pillow.price);
          calculatedPillowTotal = calculatedPillowTotal.add(price.mul(new Prisma.Decimal(quantity)));

          newPillowItems.push({
            pillowId,
            quantity,
            price
          });
        }
      }

      const hasManualTotal = totalAmount !== undefined && totalAmount !== null && String(totalAmount).trim() !== '';
      const finalTotal = hasManualTotal
        ? new Prisma.Decimal(totalAmount)
        : calculatedTotal.add(calculatedPillowTotal);
      const finalStatus = status || currentOrder.status;
      const statusTimestamps = orderStatusTimestampPatch(
        currentOrder.status,
        finalStatus,
        currentOrder
      );

      // TASK 8: location is fulfillment metadata only — never moves InventoryBalance / Transfer.
      // Allow change only when stock has not been deducted for this order (PENDING / RETURNED).
      let nextLocationId = currentOrder.locationId;
      if (locationIdRaw !== undefined) {
        nextLocationId = await resolveOptionalSellableLocationId(tx, locationIdRaw);
        if (
          nextLocationId !== currentOrder.locationId &&
          !canChangeOrderFulfillmentLocation(currentOrder.status)
        ) {
          throw new Error(
            'Cannot change fulfillment location after stock has been deducted (IN_PROCESS/DELIVERED). Location changes do not move inventory.'
          );
        }
      }

      const order = await tx.order.update({
        where: { id: orderId },
        data: {
          customerName,
          phone,
          address,
          city,
          deliveryServiceId: nextDeliveryServiceId,
          deliveredByUserId: nextDeliveredByUserId,
          confirmationUserId: resolvedConfirmationUserId,
          totalAmount: finalTotal,
          commission: calculatedCommission,
          status: finalStatus,
          trackingCode,
          note,
          locationId: nextLocationId,
          ...statusTimestamps,
          ...reportPatch.data,
          orderItems: {
            create: newOrderItems
          },
          ...(newPillowItems.length
            ? {
                pillowItems: {
                  create: newPillowItems
                }
              }
            : {})
        },
        include: {
          confirmationUser: {
            select: {
              id: true,
              name: true,
              phone: true,
              email: true,
              linkedSalesUser: {
                select: { id: true, name: true, email: true },
              },
            },
          },
          orderItems: {
             include: {
                variant: {
                   include: { product: true, size: true }
                }
             }
          },
          pillowItems: {
            include: {
              pillow: true
            }
          },
          location: { select: orderLocationSelect },
          deliveredBy: { select: { id: true, name: true } },
        }
      });

      // 5. Apply stock deduction for NEW items IF new status implies deduction
      const stockShouldBeDeducted = isStockDeductedStatus(finalStatus);

      if (stockShouldBeDeducted) {
        for (const item of newOrderItems) {
           // Check stock availability first? 
           // For "Advanced Edit" we might allow negative stock or force it, 
           // but let's just decrement.
           await tx.productVariant.update({
             where: { id: item.variantId },
             data: { stock: { decrement: item.quantity } }
           });
        }

        // LEGACY only — INVENTORY accessories go through reservation reconcile
        if (!skipLegacyAccessoryStock) {
          for (const pi of newPillowItems) {
            const locked = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
              SELECT id, stock FROM Pillow WHERE id = ${pi.pillowId} FOR UPDATE
            `;
            const pillow = locked[0];
            if (!pillow) continue;
            const previousStock = pillow.stock;
            const newStock = previousStock - pi.quantity;
            if (newStock < 0) throw new Error('Insufficient pillow stock');
            await tx.pillow.update({
              where: { id: pi.pillowId },
              data: { stock: newStock }
            });
            await tx.pillowStockHistory.create({
              data: {
                pillowId: pi.pillowId,
                quantity: -pi.quantity,
                type: 'OUTGOING',
                reason: `Advanced edit apply Order #${orderId}`,
                previousStock,
                newStock,
                userId: req.user!.id
              }
            });
          }
        }
      }

      // INVENTORY: reconcile accessory reservation to new lines + status (never touch Pillow.stock)
      if (skipLegacyAccessoryStock) {
        await orderAccessoryInventory.reconcileOrderAccessoriesInTx(tx, {
          orderId,
          locationId: nextLocationId,
          status: finalStatus,
          lines: newPillowItems.map((pi) => ({ pillowId: pi.pillowId, quantity: pi.quantity })),
          userId: req.user!.id,
        });
      }

      if (reportPatch.followUp) {
        await tx.orderFollowUp.create({
          data: { orderId, content: reportPatch.followUp, userId: req.user!.id },
        });
      }

      // Amana Management: idempotent parcel tracking init (does not touch stock / Order.status).
      if (finalStatus === OrderStatus.IN_PROCESS) {
        await amanaParcelTracking.ensureForOrderInTx(tx, {
          orderId,
          userId: req.user!.id,
        });
      }

      return order;
    });

    // Log activity
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_UPDATE',
        description: `Full update performed on Order #${orderId}`,
        details: JSON.stringify({
          orderId,
          changes: 'Full update (customer, items, status, etc.)',
          ...(nextDeliveredByUserId !== currentOrder.deliveredByUserId
            ? {
                deliveredByUserId: {
                  from: currentOrder.deliveredByUserId,
                  to: nextDeliveredByUserId,
                },
              }
            : {}),
        })
      }
    });

    res.json(updatedOrder);

  } catch (error) {
    const locErr = orderLocationErrorToHttp(error);
    if (locErr) return res.status(locErr.status).json(locErr.body);
    const cutover = cutoverErrorToHttp(error);
    if (cutover) return res.status(cutover.status).json(cutover.body);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('Error performing full update:', error);
    res.status(500).json({ error: (error as Error).message || 'Failed to update order' });
  }
});

/**
 * Quick edit (SALES / ADMIN / SUIVI) — limited fields only:
 * customerName, phone, address, city, note, items, pillowItems (supplement).
 * Status, tracking, delivery service, and location stay unchanged.
 */
router.put('/:id/quick', authMiddleware, async (req, res) => {
  try {
    const user = req.user!;
    if (
      user.role !== UserRole.SALES &&
      user.role !== UserRole.ADMIN &&
      user.role !== UserRole.SUIVI
    ) {
      return res.status(403).json({ error: 'Only sales, suivi and admin can perform quick edits' });
    }

    const { id } = req.params;
    const { customerName, phone, address, city, items, pillowItems, note, totalAmount } = req.body;

    if (!customerName || String(customerName).trim() === '') {
      return res.status(400).json({ error: 'Customer name is required' });
    }
    if (!Array.isArray(items)) {
      return res.status(400).json({ error: 'Items array is required' });
    }
    if (items.length === 0 && !(Array.isArray(pillowItems) && pillowItems.length > 0)) {
      return res.status(400).json({ error: 'Order must have at least one item or supplement' });
    }

    const hasManualTotal =
      totalAmount !== undefined && totalAmount !== null && String(totalAmount).trim() !== '';
    if (hasManualTotal) {
      const parsedTotal = Number(totalAmount);
      if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
        return res.status(400).json({ error: 'Invalid total amount' });
      }
    }

    const orderId = parseInt(id, 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'Invalid order id' });
    }

    const currentOrder = await prisma.order.findUnique({
      where: { id: orderId },
      include: { orderItems: true, pillowItems: true },
    });

    if (!currentOrder) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const scopedDeliveryServiceIds =
      user.role === UserRole.SALES ? [] : await getUserDeliveryServiceIds(user.id);
    try {
      assertCanAccessOrder(user, currentOrder, scopedDeliveryServiceIds);
    } catch (error) {
      if (error instanceof OrderAccessError) {
        return res.status(403).json({ error: error.message });
      }
      throw error;
    }

    // Products, supplements and price can only change while the order is PENDING / REPORTED.
    if (!isOpenOrderStatus(currentOrder.status)) {
      const infoOnlyOrder = await prisma.order.update({
        where: { id: orderId },
        data: {
          customerName: String(customerName).trim(),
          phone: phone != null ? String(phone) : currentOrder.phone,
          address: address != null ? String(address) : currentOrder.address,
          city: city != null ? String(city) : currentOrder.city,
          note: note != null ? String(note) : currentOrder.note,
        },
        include: {
          orderItems: {
            include: {
              variant: { include: { product: true, size: true } },
            },
          },
          pillowItems: { include: { pillow: true } },
          location: { select: orderLocationSelect },
        },
      });

      await prisma.activity.create({
        data: {
          userId: user.id,
          type: 'ORDER_UPDATE',
          description: `Quick edit performed on Order #${orderId}`,
          details: JSON.stringify({
            orderId,
            changes: `Quick edit (customer, note only — order is ${currentOrder.status})`,
          }),
        },
      });

      return res.json(infoOnlyOrder);
    }

    const updatedOrder = await prisma.$transaction(async (tx) => {
      const inventoryMode = await getInventoryMode(tx);
      const skipLegacyAccessoryStock = inventoryMode === 'INVENTORY';
      const stockWasDeducted =
        isStockDeductedStatus(currentOrder.status);

      if (stockWasDeducted) {
        for (const item of currentOrder.orderItems) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { increment: item.quantity } },
          });
        }

        if (!skipLegacyAccessoryStock) {
          for (const pi of currentOrder.pillowItems) {
            const locked = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
              SELECT id, stock FROM Pillow WHERE id = ${pi.pillowId} FOR UPDATE
            `;
            const pillow = locked[0];
            if (!pillow) continue;
            const previousStock = pillow.stock;
            const newStock = previousStock + pi.quantity;
            await tx.pillow.update({
              where: { id: pi.pillowId },
              data: { stock: newStock },
            });
            await tx.pillowStockHistory.create({
              data: {
                pillowId: pi.pillowId,
                quantity: pi.quantity,
                type: 'ADJUSTMENT',
                reason: `Quick edit revert Order #${orderId}`,
                previousStock,
                newStock,
                userId: user.id,
              },
            });
          }
        }
      }

      await tx.orderItem.deleteMany({ where: { orderId } });
      await tx.orderPillowItem.deleteMany({ where: { orderId } });
      const newOrderItems: Array<{ variantId: number; quantity: number; price: Prisma.Decimal }> = [];
      let calculatedTotal = new Prisma.Decimal(0);
      let calculatedPillowTotal = new Prisma.Decimal(0);
      let calculatedCommission = new Prisma.Decimal(0);
      const commissionSettings = await tx.commissionSettings.findFirst();

      for (const item of items) {
        const variantId = parseInt(item.variantId, 10);
        const quantity = parseInt(item.quantity, 10);
        if (!Number.isInteger(variantId) || variantId <= 0) throw new Error('Invalid variantId');
        if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Invalid item quantity');

        const variant = await tx.productVariant.findUnique({
          where: { id: variantId },
          include: { product: true },
        });
        if (!variant) throw new Error(`Variant ${variantId} not found`);

        const price = new Prisma.Decimal(item.price ?? variant.price);
        const itemTotal = price.mul(new Prisma.Decimal(quantity));
        calculatedTotal = calculatedTotal.add(itemTotal);

        if (variant.commission) {
          calculatedCommission = calculatedCommission.add(
            new Prisma.Decimal(variant.commission).mul(new Prisma.Decimal(quantity))
          );
        } else if (commissionSettings) {
          if (commissionSettings.useFixedAmount && commissionSettings.defaultFixedAmount) {
            calculatedCommission = calculatedCommission.add(
              new Prisma.Decimal(commissionSettings.defaultFixedAmount)
            );
          } else {
            calculatedCommission = calculatedCommission.add(
              itemTotal.mul(new Prisma.Decimal(commissionSettings.defaultRate).div(100))
            );
          }
        }

        newOrderItems.push({ variantId, quantity, price });
      }

      const newPillowItems: Array<{ pillowId: number; quantity: number; price: Prisma.Decimal }> = [];
      if (Array.isArray(pillowItems)) {
        for (const item of pillowItems) {
          const pillowId = parseInt(item.pillowId, 10);
          const quantity = parseInt(item.quantity, 10);
          if (!Number.isInteger(pillowId) || pillowId <= 0) throw new Error('Invalid pillowId');
          if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Invalid pillow quantity');

          const pillow = await tx.pillow.findUnique({ where: { id: pillowId } });
          if (!pillow) throw new Error(`Pillow ${pillowId} not found`);

          const price = new Prisma.Decimal(item.price ?? pillow.price);
          calculatedPillowTotal = calculatedPillowTotal.add(price.mul(new Prisma.Decimal(quantity)));
          newPillowItems.push({ pillowId, quantity, price });
        }
      }

      const finalTotal = hasManualTotal
        ? new Prisma.Decimal(totalAmount)
        : calculatedTotal.add(calculatedPillowTotal);
      const finalStatus = currentOrder.status;

      const order = await tx.order.update({
        where: { id: orderId },
        data: {
          customerName: String(customerName).trim(),
          phone: phone != null ? String(phone) : currentOrder.phone,
          address: address != null ? String(address) : currentOrder.address,
          city: city != null ? String(city) : currentOrder.city,
          note: note != null ? String(note) : currentOrder.note,
          // Locked fields — sales cannot change these via quick edit
          deliveryServiceId: currentOrder.deliveryServiceId,
          status: finalStatus,
          trackingCode: currentOrder.trackingCode,
          locationId: currentOrder.locationId,
          totalAmount: finalTotal,
          commission: calculatedCommission,
          orderItems: { create: newOrderItems },
          ...(newPillowItems.length
            ? { pillowItems: { create: newPillowItems } }
            : {}),
        },
        include: {
          orderItems: {
            include: {
              variant: { include: { product: true, size: true } },
            },
          },
          pillowItems: { include: { pillow: true } },
          location: { select: orderLocationSelect },
        },
      });

      const stockShouldBeDeducted =
        isStockDeductedStatus(finalStatus);

      if (stockShouldBeDeducted) {
        for (const item of newOrderItems) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { decrement: item.quantity } },
          });
        }

        if (!skipLegacyAccessoryStock) {
          for (const pi of newPillowItems) {
            const locked = await tx.$queryRaw<Array<{ id: number; stock: number }>>`
              SELECT id, stock FROM Pillow WHERE id = ${pi.pillowId} FOR UPDATE
            `;
            const pillow = locked[0];
            if (!pillow) continue;
            const previousStock = pillow.stock;
            const newStock = previousStock - pi.quantity;
            if (newStock < 0) throw new Error('Insufficient pillow stock');
            await tx.pillow.update({
              where: { id: pi.pillowId },
              data: { stock: newStock },
            });
            await tx.pillowStockHistory.create({
              data: {
                pillowId: pi.pillowId,
                quantity: -pi.quantity,
                type: 'OUTGOING',
                reason: `Quick edit apply Order #${orderId}`,
                previousStock,
                newStock,
                userId: user.id,
              },
            });
          }
        }
      }

      if (skipLegacyAccessoryStock) {
        await orderAccessoryInventory.reconcileOrderAccessoriesInTx(tx, {
          orderId,
          locationId: currentOrder.locationId,
          status: finalStatus,
          lines: newPillowItems.map((pi) => ({ pillowId: pi.pillowId, quantity: pi.quantity })),
          userId: user.id,
        });
      }

      return order;
    });

    await prisma.activity.create({
      data: {
        userId: user.id,
        type: 'ORDER_UPDATE',
        description: `Quick edit performed on Order #${orderId}`,
        details: JSON.stringify({
          orderId,
          changes: 'Quick edit (customer, items, supplement, note)',
        }),
      },
    });

    res.json(updatedOrder);
  } catch (error) {
    const locErr = orderLocationErrorToHttp(error);
    if (locErr) return res.status(locErr.status).json(locErr.body);
    const cutover = cutoverErrorToHttp(error);
    if (cutover) return res.status(cutover.status).json(cutover.body);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    console.error('Error performing quick update:', error);
    res.status(500).json({ error: (error as Error).message || 'Failed to update order' });
  }
});

// Delete order
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body;
    
    // Verify password (Static password check)
    // Hardcoded as requested
    const staticPassword = 'admin123456'; 
    if (password !== staticPassword) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user!.id }
    });

    if (!user) {
       return res.status(401).json({ error: 'User not found' });
    }

    // Only ADMIN can delete orders
    if (user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Only admins can delete orders' });
    }

    const orderId = parseInt(id);

    // Get order details for logging and stock restoration before deletion
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        orderItems: {
          include: {
            variant: true
          }
        },
        pillowItems: true,
      }
    });

    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    await prisma.$transaction(async (tx) => {
      // INVENTORY: release/reverse reservation then detach FK before delete
      await orderAccessoryInventory.prepareOrderDeleteInTx(tx, {
        orderId,
        userId: req.user!.id,
      });

      // Restore mattress stock if order was not cancelled/returned/pending
      if (isStockDeductedStatus(order.status)) {
        for (const item of order.orderItems) {
          await tx.productVariant.update({
            where: { id: item.variantId },
            data: { stock: { increment: item.quantity } }
          });

          await tx.stockHistory.create({
            data: {
              variantId: item.variantId,
              quantity: item.quantity,
              type: 'ADJUSTMENT',
              reason: `Order #${order.id} deleted (Restored)`,
              previousStock: item.variant.stock,
              newStock: item.variant.stock + item.quantity,
              userId: req.user!.id
            }
          });
        }      }

      await tx.order.delete({
        where: { id: orderId }
      });
    });

    // Log activity
    await prisma.activity.create({
      data: {
        userId: req.user!.id,
        type: 'ORDER_DELETE',
        description: `Order #${orderId} deleted by ${user.name}`,
        details: JSON.stringify({
          orderId,
          customerName: order.customerName,
          amount: order.totalAmount
        })
      }
    });

    res.json({ message: 'Order deleted successfully' });
  } catch (error) {
    console.error('Error deleting order:', error);
    if (error instanceof ReservationDomainError) {
      const mapped = reservationErrorToHttp(error);
      return res.status(mapped.status).json(mapped.body);
    }
    res.status(500).json({ error: 'Failed to delete order' });
  }
});

export default router;
