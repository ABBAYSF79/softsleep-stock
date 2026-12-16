import {
  DeliveryAttemptResult,
  DeliveryFulfillmentMode,
  OrderStatus,
  Prisma,
  PrismaClient,
  UserRole,
} from '@prisma/client';

const BUSINESS_TIME_ZONE = 'Africa/Casablanca';
const ymdFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE });

function moroccoYmd(date: Date): string {
  return ymdFormatter.format(date);
}

function isValidYmd(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const probe = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return probe.toISOString().slice(0, 10) === value;
}

function addDaysToYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Wide UTC window covering Morocco calendar days [fromYmd, toYmd]. */
function dayWindow(fromYmd: string, toYmd: string): { gte: Date; lt: Date } {
  const pad = 3 * 60 * 60 * 1000;
  return {
    gte: new Date(new Date(`${fromYmd}T00:00:00.000Z`).getTime() - pad),
    lt: new Date(new Date(`${addDaysToYmd(toYmd, 1)}T00:00:00.000Z`).getTime() + pad),
  };
}

export type SoftSleepLivreurReportRow = {
  livreurId: number;
  name: string;
  expedied: number;
  delivered: number;
  returned: number;
  inRoute: number;
  /** delivered / (delivered + returned) * 100; null if no closed attempts */
  successRate: number | null;
  amountDelivered: string;
  /** Ranking hint: top = better */
  performance: 'excellent' | 'good' | 'average' | 'weak' | 'idle';
};

export type SoftSleepDeliveryReport = {
  from: string;
  to: string;
  isToday: boolean;
  generatedAt: string;
  totals: {
    expedied: number;
    delivered: number;
    returned: number;
    inRoute: number;
    amountDelivered: string;
    successRate: number | null;
  };
  livreurs: SoftSleepLivreurReportRow[];
};

function rate(delivered: number, returned: number): number | null {
  const closed = delivered + returned;
  if (closed === 0) return null;
  return Math.round((delivered / closed) * 1000) / 10;
}

function performanceLabel(
  row: Pick<SoftSleepLivreurReportRow, 'expedied' | 'delivered' | 'returned' | 'inRoute' | 'successRate'>
): SoftSleepLivreurReportRow['performance'] {
  const activity = row.expedied + row.delivered + row.returned + row.inRoute;
  if (activity === 0) return 'idle';
  if (row.successRate == null) {
    // Only in-route or only expedied, nothing closed yet
    return row.inRoute > 0 || row.expedied > 0 ? 'average' : 'idle';
  }
  if (row.successRate >= 85 && row.delivered >= 2) return 'excellent';
  if (row.successRate >= 70) return 'good';
  if (row.successRate >= 50) return 'average';
  return 'weak';
}

export class SoftSleepDeliveryReportService {
  constructor(private prisma: PrismaClient) {}

  async report(args: { from?: string; to?: string; days?: number; now?: Date }): Promise<SoftSleepDeliveryReport> {
    const now = args.now ?? new Date();
    const today = moroccoYmd(now);

    let from = args.from?.trim() || '';
    let to = args.to?.trim() || '';

    if (args.days != null && Number.isFinite(args.days) && args.days > 0) {
      const days = Math.min(Math.max(Math.floor(args.days), 1), 90);
      to = today;
      from = addDaysToYmd(today, -(days - 1));
    } else if (from && !to) {
      to = from;
    } else if (!from && !to) {
      from = today;
      to = today;
    }

    if (!isValidYmd(from) || !isValidYmd(to)) {
      throw Object.assign(new Error('from/to must be YYYY-MM-DD'), { code: 'INVALID_DATE', status: 400 });
    }
    if (from > to) {
      throw Object.assign(new Error('from must be <= to'), { code: 'INVALID_DATE_RANGE', status: 400 });
    }

    const window = dayWindow(from, to);

    const livreurs = await this.prisma.user.findMany({
      where: {
        role: UserRole.LIVREUR,
        deliveryServices: {
          some: {
            deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP },
          },
        },
      },
      select: { id: true, name: true, active: true },
      orderBy: { name: 'asc' },
    });

    const livreurIds = livreurs.map((l) => l.id);
    if (livreurIds.length === 0) {
      return {
        from,
        to,
        isToday: from === today && to === today,
        generatedAt: now.toISOString(),
        totals: {
          expedied: 0,
          delivered: 0,
          returned: 0,
          inRoute: 0,
          amountDelivered: '0',
          successRate: null,
        },
        livreurs: [],
      };
    }

    const [startedAttempts, endedAttempts, inRouteGroups, deliveredOrders] = await Promise.all([
      this.prisma.deliveryAttempt.findMany({
        where: {
          livreurUserId: { in: livreurIds },
          startedAt: window,
          order: { deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP } },
        },
        select: { livreurUserId: true, startedAt: true },
      }),
      this.prisma.deliveryAttempt.findMany({
        where: {
          livreurUserId: { in: livreurIds },
          endedAt: window,
          result: {
            in: [DeliveryAttemptResult.DELIVERED, DeliveryAttemptResult.RETURNED_TO_PENDING],
          },
          order: { deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP } },
        },
        select: { livreurUserId: true, endedAt: true, result: true },
      }),
      this.prisma.order.groupBy({
        by: ['assignedLivreurId'],
        where: {
          status: OrderStatus.EXPEDIE,
          assignedLivreurId: { in: livreurIds },
          deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP },
        },
        _count: { id: true },
      }),
      this.prisma.order.findMany({
        where: {
          status: OrderStatus.DELIVERED,
          deliveredByUserId: { in: livreurIds },
          deliveredAt: window,
          deliveryService: { fulfillmentMode: DeliveryFulfillmentMode.SOFTSLEEP },
        },
        select: { deliveredByUserId: true, deliveredAt: true, totalAmount: true },
      }),
    ]);

    type Acc = {
      expedied: number;
      delivered: number;
      returned: number;
      inRoute: number;
      amount: Prisma.Decimal;
    };
    const byLivreur = new Map<number, Acc>();
    for (const l of livreurs) {
      byLivreur.set(l.id, {
        expedied: 0,
        delivered: 0,
        returned: 0,
        inRoute: 0,
        amount: new Prisma.Decimal(0),
      });
    }

    for (const a of startedAttempts) {
      if (moroccoYmd(a.startedAt) < from || moroccoYmd(a.startedAt) > to) continue;
      const acc = byLivreur.get(a.livreurUserId);
      if (acc) acc.expedied += 1;
    }

    for (const a of endedAttempts) {
      if (!a.endedAt) continue;
      const ymd = moroccoYmd(a.endedAt);
      if (ymd < from || ymd > to) continue;
      const acc = byLivreur.get(a.livreurUserId);
      if (!acc) continue;
      if (a.result === DeliveryAttemptResult.DELIVERED) acc.delivered += 1;
      if (a.result === DeliveryAttemptResult.RETURNED_TO_PENDING) acc.returned += 1;
    }

    for (const g of inRouteGroups) {
      if (g.assignedLivreurId == null) continue;
      const acc = byLivreur.get(g.assignedLivreurId);
      if (acc) acc.inRoute = g._count.id;
    }

    for (const o of deliveredOrders) {
      if (!o.deliveredByUserId || !o.deliveredAt) continue;
      const ymd = moroccoYmd(o.deliveredAt);
      if (ymd < from || ymd > to) continue;
      const acc = byLivreur.get(o.deliveredByUserId);
      if (acc) acc.amount = acc.amount.add(o.totalAmount);
    }

    const rows: SoftSleepLivreurReportRow[] = livreurs
      .filter((l) => l.active || (byLivreur.get(l.id)?.expedied ?? 0) > 0 || (byLivreur.get(l.id)?.delivered ?? 0) > 0)
      .map((l) => {
        const acc = byLivreur.get(l.id)!;
        const successRate = rate(acc.delivered, acc.returned);
        const row: SoftSleepLivreurReportRow = {
          livreurId: l.id,
          name: l.name,
          expedied: acc.expedied,
          delivered: acc.delivered,
          returned: acc.returned,
          inRoute: acc.inRoute,
          successRate,
          amountDelivered: acc.amount.toFixed(2),
          performance: 'idle',
        };
        row.performance = performanceLabel(row);
        return row;
      })
      .sort((a, b) => {
        // Active performers first, then by success rate, then delivered
        const score = (r: SoftSleepLivreurReportRow) => {
          const perf =
            r.performance === 'excellent'
              ? 4
              : r.performance === 'good'
                ? 3
                : r.performance === 'average'
                  ? 2
                  : r.performance === 'weak'
                    ? 1
                    : 0;
          return perf * 1_000_000 + (r.successRate ?? -1) * 1000 + r.delivered * 10 + r.expedied;
        };
        return score(b) - score(a);
      });

    const totals = rows.reduce(
      (t, r) => {
        t.expedied += r.expedied;
        t.delivered += r.delivered;
        t.returned += r.returned;
        t.inRoute += r.inRoute;
        t.amount = t.amount.add(new Prisma.Decimal(r.amountDelivered));
        return t;
      },
      {
        expedied: 0,
        delivered: 0,
        returned: 0,
        inRoute: 0,
        amount: new Prisma.Decimal(0),
      }
    );

    return {
      from,
      to,
      isToday: from === today && to === today,
      generatedAt: now.toISOString(),
      totals: {
        expedied: totals.expedied,
        delivered: totals.delivered,
        returned: totals.returned,
        inRoute: totals.inRoute,
        amountDelivered: totals.amount.toFixed(2),
        successRate: rate(totals.delivered, totals.returned),
      },
      livreurs: rows,
    };
  }
}
