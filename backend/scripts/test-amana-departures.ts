/**
 * Amana Management — daily departures (orders entering IN_PROCESS per Morocco day),
 * end-of-day report, and list fields (amount to collect, last note).
 * Runs against the service directly; creates and cleans up its own orders.
 */
import { AmanaParcelStatus, OrderStatus, PrismaClient, UserRole } from '@prisma/client';
import { AmanaParcelTrackingService } from '../src/services/AmanaParcelTrackingService';

const prisma = new PrismaClient();
const service = new AmanaParcelTrackingService(prisma);

let failures = 0;
function assert(cond: unknown, label: string) {
  if (cond) console.log(`  ✓ ${label}`);
  else {
    failures += 1;
    console.error(`  ✗ ${label}`);
  }
}

async function main() {
  const admin = await prisma.user.findFirst({ where: { role: UserRole.ADMIN, active: true } });
  if (!admin) throw new Error('No active admin user');

  // 2026-12-07 10:30 Morocco (UTC+1) = 09:30Z
  const now = new Date('2026-12-07T09:30:00.000Z');
  const baseline = await service.departuresSummary({ user: admin, now });

  const tag = `DEP-TEST-${Date.now()}`;
  const make = (inProcessAt: Date, status: OrderStatus) =>
    prisma.order.create({
      data: {
        customerName: tag,
        phone: '0600000000',
        city: 'Rabat',
        address: 'test',
        status,
        inProcessAt,
        totalAmount: 0,
        commission: 0,
        userId: admin.id,
      },
    });

  const created = await Promise.all([
    // Today in Morocco
    make(new Date('2026-12-07T08:00:00.000Z'), OrderStatus.IN_PROCESS),
    // Already delivered but departed today → still counted today
    make(new Date('2026-12-07T09:00:00.000Z'), OrderStatus.DELIVERED),
    // 23:30Z on Dec 6 = 00:30 Dec 7 in Morocco → today
    make(new Date('2026-12-06T23:30:00.000Z'), OrderStatus.RETURNED),
    // Yesterday
    make(new Date('2026-12-06T12:00:00.000Z'), OrderStatus.IN_PROCESS),
    // Last week Friday (not this week)
    make(new Date('2026-12-04T12:00:00.000Z'), OrderStatus.IN_PROCESS),
  ]);

  try {
    const s = await service.departuresSummary({ user: admin, now });
    console.log('Summary');
    assert(s.todayDate === '2026-12-07', 'today is the Morocco day');
    assert(s.weekStart === '2026-12-07', 'week starts Monday');
    assert(s.days.length === 14, '14 days returned');
    assert(s.days[13].date === '2026-12-07', 'series ends today');
    assert(s.today - baseline.today === 3, 'today +3 (includes delivered/returned + midnight edge)');
    assert(s.yesterday - baseline.yesterday === 1, 'yesterday +1');
    assert(s.thisWeek - baseline.thisWeek === 3, 'this week +3');
    assert(s.total - baseline.total === 5, 'total +5');

    console.log('Day list');
    const today = await service.departuresForDay({ user: admin, date: '2026-12-07' });
    const mine = today.data.filter((o) => o.customerName === tag);
    assert(mine.length === 3, 'day list has the 3 orders of today');
    assert(
      mine.some((o) => o.orderStatus === 'DELIVERED') && mine.some((o) => o.orderStatus === 'RETURNED'),
      'day list keeps current order status'
    );
    const yesterday = await service.departuresForDay({ user: admin, date: '2026-12-06' });
    assert(
      yesterday.data.filter((o) => o.customerName === tag).length === 1,
      'midnight-edge order not listed on Dec 6'
    );

    let invalid = false;
    try {
      await service.departuresForDay({ user: admin, date: '2026-02-30' });
    } catch {
      invalid = true;
    }
    assert(invalid, 'invalid date rejected');
  } finally {
    await prisma.order.deleteMany({ where: { id: { in: created.map((o) => o.id) } } });
  }

  await dailyReportChecks(admin);

  console.log(failures ? `\n${failures} failure(s)` : '\nAll departures checks passed');
  process.exitCode = failures ? 1 : 0;
}

async function dailyReportChecks(admin: Parameters<typeof service.dailyReport>[0]['user']) {
  const now = new Date();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(now);
  const baseline = await service.dailyReport({ user: admin, date: today, now });

  const tag = `REPORT-TEST-${Date.now()}`;
  const base = {
    customerName: tag,
    phone: '0600000000',
    city: 'Rabat',
    address: 'test',
    commission: 0,
    userId: admin.id,
    inProcessAt: now,
  };

  const atPostOffice = await prisma.order.create({
    data: {
      ...base,
      status: OrderStatus.IN_PROCESS,
      totalAmount: 1290,
      amanaParcelTracking: {
        create: {
          status: AmanaParcelStatus.A_RECUPERER,
          initialStatusAt: now,
          lastStatusAt: now,
          history: {
            create: [
              {
                oldStatus: AmanaParcelStatus.SORTI_A_DESTINATION,
                newStatus: AmanaParcelStatus.A_RECUPERER,
                changedAt: now,
                changedByUserId: admin.id,
                note: 'Client absent, rappeler demain',
              },
            ],
          },
        },
      },
    },
  });
  const flipped = await prisma.order.create({
    data: {
      ...base,
      status: OrderStatus.IN_PROCESS,
      totalAmount: 800,
      amanaParcelTracking: {
        create: {
          status: AmanaParcelStatus.LIVREE,
          initialStatusAt: now,
          lastStatusAt: now,
          history: {
            create: [
              { newStatus: AmanaParcelStatus.LIVREE, changedAt: now },
              { oldStatus: AmanaParcelStatus.LIVREE, newStatus: AmanaParcelStatus.ENVOI_ARRIVE, changedAt: now },
              { oldStatus: AmanaParcelStatus.ENVOI_ARRIVE, newStatus: AmanaParcelStatus.LIVREE, changedAt: now },
            ],
          },
        },
      },
    },
  });
  const closed = await prisma.order.create({
    data: { ...base, status: OrderStatus.DELIVERED, deliveredAt: now, totalAmount: 500 },
  });
  const ids = [atPostOffice.id, flipped.id, closed.id];

  try {
    console.log('Daily report');
    const r = await service.dailyReport({ user: admin, date: today, now });
    const count = (rep: typeof r, code: string) =>
      rep.amanaStatusChanges.find((s) => s.code === code)?.count ?? 0;
    assert(r.isToday, 'report is for today');
    assert(r.departed - baseline.departed === 3, 'departed +3');
    assert(count(r, 'A_RECUPERER') - count(baseline, 'A_RECUPERER') === 1, 'à récupérer +1');
    assert(count(r, 'LIVREE') - count(baseline, 'LIVREE') === 1, 'LIVREE counted once per parcel');
    assert(r.ordersDelivered.count - baseline.ordersDelivered.count === 1, 'closed delivered +1');
    assert(
      Math.abs(Number(r.ordersDelivered.amount) - Number(baseline.ordersDelivered.amount) - 500) < 0.005,
      'closed delivered amount +500'
    );
    assert(r.snapshot.atPostOffice - baseline.snapshot.atPostOffice === 1, 'snapshot at post office +1');

    let invalid = false;
    try {
      await service.dailyReport({ user: admin, date: '2026-13-01' });
    } catch {
      invalid = true;
    }
    assert(invalid, 'invalid report date rejected');

    console.log('List fields');
    const list = await service.listActive({ user: admin, search: tag, limit: 50 });
    const row = list.data.find((o) => o.id === atPostOffice.id);
    assert(row?.totalAmount === '1290', 'list returns totalAmount');
    assert(row?.amanaTracking?.lastNote?.note === 'Client absent, rappeler demain', 'list returns last note');
    assert(row?.amanaTracking?.lastNote?.status.code === 'A_RECUPERER', 'last note carries its status');
    const flippedRow = list.data.find((o) => o.id === flipped.id);
    assert(flippedRow?.amanaTracking?.lastNote === null, 'no note → lastNote null');
  } finally {
    await prisma.order.deleteMany({ where: { id: { in: ids } } });
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
