import {
  DeliveryAttemptResult,
  DeliveryFulfillmentMode,
  OrderStatus,
  Prisma,
  PrismaClient,
  UserRole,
} from '@prisma/client';

type Tx = Prisma.TransactionClient;

export class SoftSleepDeliveryError extends Error {
  code: string;
  status: number;

  constructor(message: string, code: string, status = 400) {
    super(message);
    this.name = 'SoftSleepDeliveryError';
    this.code = code;
    this.status = status;
  }
}

export function softSleepErrorToHttp(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (error instanceof SoftSleepDeliveryError) {
    return { status: error.status, body: { error: error.message, code: error.code } };
  }
  return null;
}

export function parseAssignedLivreurId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new SoftSleepDeliveryError('Invalid assignedLivreurId', 'INVALID_ASSIGNED_LIVREUR');
  }
  return n;
}

/** Load SoftSleep service + livreur membership; throws if invalid for dispatch/take. */
export async function assertSoftSleepLivreurForOrder(
  db: PrismaClient | Tx,
  order: { deliveryServiceId: number | null },
  livreurUserId: number
): Promise<{ deliveryServiceId: number }> {
  if (!order.deliveryServiceId) {
    throw new SoftSleepDeliveryError(
      'Order must have a SoftSleep delivery service before Expédié',
      'SOFTSLEEP_SERVICE_REQUIRED'
    );
  }

  const service = await db.deliveryService.findUnique({
    where: { id: order.deliveryServiceId },
    select: { id: true, active: true, fulfillmentMode: true },
  });

  if (!service || !service.active) {
    throw new SoftSleepDeliveryError('Delivery service not found or inactive', 'DELIVERY_SERVICE_INVALID');
  }

  if (service.fulfillmentMode !== DeliveryFulfillmentMode.SOFTSLEEP) {
    throw new SoftSleepDeliveryError(
      'Expédié is only allowed for SoftSleep delivery services',
      'NOT_SOFTSLEEP_SERVICE'
    );
  }

  const livreur = await db.user.findFirst({
    where: {
      id: livreurUserId,
      role: UserRole.LIVREUR,
      active: true,
      deliveryServices: { some: { deliveryServiceId: service.id } },
    },
    select: { id: true },
  });

  if (!livreur) {
    throw new SoftSleepDeliveryError(
      'Livreur must be active and assigned to this SoftSleep delivery service',
      'LIVREUR_NOT_ON_SERVICE'
    );
  }

  return { deliveryServiceId: service.id };
}

export async function nextDeliveryAttemptNumber(tx: Tx, orderId: number): Promise<number> {
  const last = await tx.deliveryAttempt.findFirst({
    where: { orderId },
    orderBy: { attemptNumber: 'desc' },
    select: { attemptNumber: true },
  });
  return (last?.attemptNumber ?? 0) + 1;
}

export async function createInProgressAttempt(
  tx: Tx,
  params: {
    orderId: number;
    livreurUserId: number;
    startedByUserId: number;
    note?: string | null;
  }
) {
  const open = await tx.deliveryAttempt.findFirst({
    where: { orderId: params.orderId, result: DeliveryAttemptResult.IN_PROGRESS },
    select: { id: true },
  });
  if (open) {
    throw new SoftSleepDeliveryError(
      'Order already has an in-progress delivery attempt',
      'ATTEMPT_IN_PROGRESS',
      409
    );
  }

  const attemptNumber = await nextDeliveryAttemptNumber(tx, params.orderId);
  return tx.deliveryAttempt.create({
    data: {
      orderId: params.orderId,
      livreurUserId: params.livreurUserId,
      attemptNumber,
      startedByUserId: params.startedByUserId,
      result: DeliveryAttemptResult.IN_PROGRESS,
      note: params.note ?? null,
    },
  });
}

export async function closeInProgressAttempt(
  tx: Tx,
  params: {
    orderId: number;
    endedByUserId: number;
    result: typeof DeliveryAttemptResult.DELIVERED | typeof DeliveryAttemptResult.RETURNED_TO_PENDING;
    note?: string | null;
  }
) {
  const open = await tx.deliveryAttempt.findFirst({
    where: { orderId: params.orderId, result: DeliveryAttemptResult.IN_PROGRESS },
    orderBy: { attemptNumber: 'desc' },
  });

  if (!open) {
    throw new SoftSleepDeliveryError(
      'No in-progress delivery attempt to close',
      'NO_OPEN_ATTEMPT',
      409
    );
  }

  return tx.deliveryAttempt.update({
    where: { id: open.id },
    data: {
      result: params.result,
      endedAt: new Date(),
      endedByUserId: params.endedByUserId,
      ...(params.note !== undefined ? { note: params.note } : {}),
    },
  });
}

export function expedieTimestampPatch(
  previousStatus: OrderStatus | string,
  nextStatus: OrderStatus | string | undefined | null
): { expedieAt?: Date; assignedLivreurId?: number | null } {
  if (!nextStatus || nextStatus === previousStatus) return {};
  if (nextStatus === OrderStatus.EXPEDIE) {
    return { expedieAt: new Date() };
  }
  return {};
}

export type LastReturnedAttemptHint = {
  livreurName: string;
  endedAt: Date;
  livreurUserId: number;
  attemptNumber: number;
  note: string | null;
};

/** Compact hint for UI when order was previously returned from EXPEDIE. */
export async function loadLastReturnedAttemptMap(
  db: PrismaClient | Tx,
  orderIds: number[]
): Promise<Map<number, LastReturnedAttemptHint>> {
  const map = new Map<number, LastReturnedAttemptHint>();
  if (orderIds.length === 0) return map;

  const rows = await db.deliveryAttempt.findMany({
    where: {
      orderId: { in: orderIds },
      result: DeliveryAttemptResult.RETURNED_TO_PENDING,
      endedAt: { not: null },
    },
    orderBy: [{ orderId: 'asc' }, { endedAt: 'desc' }],
    include: { livreur: { select: { id: true, name: true } } },
  });

  for (const row of rows) {
    if (map.has(row.orderId) || !row.endedAt) continue;
    map.set(row.orderId, {
      livreurName: row.livreur.name,
      endedAt: row.endedAt,
      livreurUserId: row.livreurUserId,
      attemptNumber: row.attemptNumber,
      note: row.note ?? null,
    });
  }
  return map;
}

export function withLastReturnedAttempt<T extends { id: number; status: OrderStatus }>(
  order: T,
  hint: LastReturnedAttemptHint | undefined
) {
  const show =
    hint &&
    (order.status === OrderStatus.PENDING || order.status === OrderStatus.REPORTED)
      ? {
          livreurName: hint.livreurName,
          endedAt: hint.endedAt,
          livreurUserId: hint.livreurUserId,
          attemptNumber: hint.attemptNumber,
          note: hint.note,
        }
      : null;
  return { ...order, lastReturnedAttempt: show };
}
