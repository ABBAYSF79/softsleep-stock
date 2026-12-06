import { Prisma, PrismaClient, User, UserRole } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export class DeliveredByError extends Error {
  constructor(
    message: string,
    public readonly code: 'DELIVERED_BY_REQUIRED' | 'DELIVERED_BY_INVALID',
    public readonly livreurs?: Array<{ id: number; name: string }>
  ) {
    super(message);
    this.name = 'DeliveredByError';
  }
}

export function parseDeliveredByUserId(raw: unknown): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '' || raw === 'none') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Active livreurs currently assigned to a delivery service. */
export async function getServiceLivreurs(db: Db, deliveryServiceId: number) {
  return db.user.findMany({
    where: {
      role: UserRole.LIVREUR,
      active: true,
      deliveryServices: { some: { deliveryServiceId } },
    },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}

/**
 * Livreur credited when an order becomes DELIVERED:
 * - LIVREUR actor → themself
 * - ADMIN / SUIVI → 0 livreurs: null, 1 livreur: that livreur, 2+: must choose one
 */
export async function resolveDeliveredByOnDeliver(
  db: Db,
  actor: User,
  deliveryServiceId: number | null,
  requested: number | null | undefined
): Promise<number | null> {
  if (actor.role === UserRole.LIVREUR) {
    return actor.id;
  }
  if (!deliveryServiceId) {
    return null;
  }

  const livreurs = await getServiceLivreurs(db, deliveryServiceId);
  if (livreurs.length === 0) {
    return null;
  }

  if (requested) {
    if (!livreurs.some((l) => l.id === requested)) {
      throw new DeliveredByError(
        'Selected livreur is not assigned to this delivery service',
        'DELIVERED_BY_INVALID'
      );
    }
    return requested;
  }

  if (livreurs.length === 1) {
    return livreurs[0].id;
  }

  throw new DeliveredByError(
    'Choose the livreur who delivered this order',
    'DELIVERED_BY_REQUIRED',
    livreurs
  );
}

/** Admin correction of the credited livreur on an already DELIVERED order. */
export async function assertValidDeliveredByChoice(
  db: Db,
  deliveryServiceId: number | null,
  userId: number
): Promise<void> {
  if (!deliveryServiceId) {
    throw new DeliveredByError(
      'Order has no delivery service',
      'DELIVERED_BY_INVALID'
    );
  }
  const livreurs = await getServiceLivreurs(db, deliveryServiceId);
  if (!livreurs.some((l) => l.id === userId)) {
    throw new DeliveredByError(
      'Selected livreur is not assigned to this delivery service',
      'DELIVERED_BY_INVALID'
    );
  }
}

export function deliveredByErrorToHttp(error: unknown) {
  if (!(error instanceof DeliveredByError)) return null;
  return {
    status: 400,
    body: { error: error.message, code: error.code, livreurs: error.livreurs },
  };
}
