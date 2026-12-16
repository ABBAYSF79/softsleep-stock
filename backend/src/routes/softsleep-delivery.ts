import express from 'express';
import {
  DeliveryFulfillmentMode,
  OrderStatus,
  PrismaClient,
  UserRole,
} from '@prisma/client';
import { authMiddleware } from '../middleware/auth';
import { buildOrderAccessWhere } from '../utils/order-access';
import { SoftSleepDeliveryReportService } from '../services/SoftSleepDeliveryReportService';

const router = express.Router();
const prisma = new PrismaClient();
const reportService = new SoftSleepDeliveryReportService(prisma);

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

function assertBoardAccess(role: UserRole): boolean {
  return role === UserRole.ADMIN || role === UserRole.SUIVI;
}

/**
 * GET /api/softsleep-delivery
 * Expédié SoftSleep orders, filter by assigned livreur (+ search).
 */
router.get('/', authMiddleware, async (req, res) => {
  try {
    if (!assertBoardAccess(req.user!.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const page = parsePositiveInt(firstQueryString(req.query.page)) ?? 1;
    const limit = Math.min(parsePositiveInt(firstQueryString(req.query.limit)) ?? 25, 100);
    const search = firstQueryString(req.query.search);
    const assignedLivreurId = parsePositiveInt(firstQueryString(req.query.assignedLivreurId));

    const accessWhere = await buildOrderAccessWhere(req.user!);
    const and: Record<string, unknown>[] = [
      accessWhere,
      {
        status: OrderStatus.EXPEDIE,
        deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP },
      },
    ];

    if (assignedLivreurId) {
      and.push({ assignedLivreurId });
    }

    if (search) {
      and.push({
        OR: [
          { customerName: { contains: search } },
          { phone: { contains: search } },
          { city: { contains: search } },
          ...(Number.isNaN(Number(search)) ? [] : [{ id: Number(search) }]),
        ],
      });
    }

    const where = { AND: and };
    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ expedieAt: 'asc' }, { id: 'asc' }],
        include: {
          assignedLivreur: { select: { id: true, name: true } },
          deliveryService: {
            select: { id: true, name: true, fulfillmentMode: true },
          },
          orderItems: {
            include: {
              variant: { include: { product: true, size: true } },
            },
          },
          pillowItems: { include: { pillow: true } },
          _count: { select: { deliveryAttempts: true } },
        },
      }),
    ]);

    res.json({
      data: orders.map((o) => ({
        ...o,
        attemptCount: o._count.deliveryAttempts,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    console.error('Error listing SoftSleep delivery orders:', error);
    res.status(500).json({ error: 'Failed to list SoftSleep delivery orders' });
  }
});

/** Workload summary for the SoftSleep board (all SoftSleep livreurs). */
router.get('/workload', authMiddleware, async (req, res) => {
  try {
    if (!assertBoardAccess(req.user!.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const livreurs = await prisma.user.findMany({
      where: {
        role: UserRole.LIVREUR,
        active: true,
        deliveryServices: {
          some: {
            deliveryService: {
              fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP,
              active: true,
            },
          },
        },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });

    const counts = await prisma.order.groupBy({
      by: ['assignedLivreurId'],
      where: {
        status: OrderStatus.EXPEDIE,
        assignedLivreurId: { in: livreurs.map((l) => l.id) },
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
    console.error('Error fetching SoftSleep workload:', error);
    res.status(500).json({ error: 'Failed to fetch SoftSleep workload' });
  }
});

/**
 * SoftSleep livreur performance report.
 * - ?date=YYYY-MM-DD → that day
 * - ?days=7 → last N days including today (max 90)
 * - ?from=&to= → custom range
 */
router.get('/report', authMiddleware, async (req, res) => {
  try {
    if (!assertBoardAccess(req.user!.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const date = firstQueryString(req.query.date);
    const from = firstQueryString(req.query.from);
    const to = firstQueryString(req.query.to);
    const daysRaw = firstQueryString(req.query.days);
    const days = daysRaw ? parseInt(daysRaw, 10) : undefined;

    const report = await reportService.report({
      from: from ?? date,
      to: to ?? date,
      days: Number.isFinite(days as number) ? days : undefined,
    });
    res.json(report);
  } catch (error: any) {
    if (error?.code === 'INVALID_DATE' || error?.code === 'INVALID_DATE_RANGE') {
      return res.status(error.status ?? 400).json({ error: error.message, code: error.code });
    }
    console.error('Error building SoftSleep report:', error);
    res.status(500).json({ error: 'Failed to build SoftSleep delivery report' });
  }
});

/** Attempt history for one order. */
router.get('/:orderId/attempts', authMiddleware, async (req, res) => {
  try {
    if (!assertBoardAccess(req.user!.role)) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const orderId = parsePositiveInt(req.params.orderId);
    if (!orderId) {
      return res.status(400).json({ error: 'Invalid order id' });
    }

    const accessWhere = await buildOrderAccessWhere(req.user!);
    const order = await prisma.order.findFirst({
      where: { AND: [{ id: orderId }, accessWhere] },
      select: { id: true },
    });
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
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

export default router;
