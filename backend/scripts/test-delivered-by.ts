import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';
import { OrderStatus, PrismaClient, UserRole } from '@prisma/client';

dotenv.config();

const prisma = new PrismaClient();
const API_BASE = process.env.API_BASE_URL || 'http://localhost:3001/api';

type TestResult = { name: string; passed: boolean; detail?: string };
const results: TestResult[] = [];

function record(name: string, passed: boolean, detail?: string) {
  results.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'} - ${name}${detail ? `: ${detail}` : ''}`);
}

async function apiRequest(
  path: string,
  token: string,
  options: RequestInit = {}
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

function signToken(user: { id: number; email: string; role: UserRole }) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
    },
    process.env.JWT_SECRET!,
    { algorithm: 'HS256' }
  );
}

const patchStatus = (token: string, id: number, body: Record<string, unknown>) =>
  apiRequest(`/orders/${id}/status`, token, { method: 'PATCH', body: JSON.stringify(body) });

const listIds = (body: any): number[] =>
  (Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []).map(
    (order: { id: number }) => order.id
  );

async function main() {
  const suffix = Date.now();
  const startedAt = new Date();
  const serviceIds: number[] = [];
  const orderIds: number[] = [];
  const userIds: number[] = [];

  try {
    const admin = await prisma.user.findFirst({ where: { role: UserRole.ADMIN, active: true } });
    if (!admin) throw new Error('No active admin user found');
    const adminToken = signToken(admin);

    const createService = async (label: string) => {
      const service = await prisma.deliveryService.create({
        data: { name: `DeliveredBy Test ${label} ${suffix}`, cities: JSON.stringify(['Casablanca']), active: true },
      });
      serviceIds.push(service.id);
      return service.id;
    };
    const serviceMulti = await createService('Multi');
    const serviceSingle = await createService('Single');
    const serviceEmpty = await createService('Empty');

    const createLivreur = async (label: string, deliveryServiceId: number) => {
      const user = await prisma.user.create({
        data: {
          name: `DeliveredBy ${label} ${suffix}`,
          email: `delivered-by-${label.toLowerCase()}-${suffix}@test.local`,
          password: await bcrypt.hash('delivered-by-test', 10),
          role: UserRole.LIVREUR,
          deliveryServices: { create: [{ deliveryServiceId }] },
        },
      });
      userIds.push(user.id);
      return user;
    };
    const livreur1 = await createLivreur('L1', serviceMulti);
    const livreur2 = await createLivreur('L2', serviceMulti);
    const livreur3 = await createLivreur('L3', serviceSingle);
    const token1 = signToken(livreur1);
    const token2 = signToken(livreur2);

    // Orders without items so status changes never touch stock.
    const createOrder = async (deliveryServiceId: number) => {
      const order = await prisma.order.create({
        data: {
          userId: admin.id,
          customerName: `DeliveredBy Customer ${suffix}`,
          status: OrderStatus.PENDING,
          totalAmount: 1000,
          commission: 0,
          deliveryServiceId,
          city: 'Casablanca',
        },
      });
      orderIds.push(order.id);
      return order.id;
    };
    const o1 = await createOrder(serviceMulti);
    const o2 = await createOrder(serviceMulti);
    const o3 = await createOrder(serviceSingle);
    const o4 = await createOrder(serviceEmpty);
    const o5 = await createOrder(serviceMulti);
    const o6 = await createOrder(serviceSingle);

    // --- Livreur delivers: credited automatically ---
    const before2 = await apiRequest('/orders?limit=200', token2);
    record('Both livreurs see open order of their service', listIds(before2.body).includes(o1));

    const deliver1 = await patchStatus(token1, o1, { status: 'DELIVERED' });
    record(
      'Livreur marking DELIVERED is credited automatically',
      deliver1.status === 200 && deliver1.body?.deliveredByUserId === livreur1.id,
      `status=${deliver1.status}, deliveredBy=${deliver1.body?.deliveredByUserId}`
    );

    const list1 = await apiRequest('/orders?limit=200', token1);
    const list2 = await apiRequest('/orders?limit=200', token2);
    record('Delivering livreur still sees the order', listIds(list1.body).includes(o1));
    record('Other livreur no longer sees the delivered order', !listIds(list2.body).includes(o1));

    const get2 = await apiRequest(`/orders/${o1}`, token2);
    record('Other livreur GET delivered order is forbidden', get2.status === 403, `status=${get2.status}`);

    const again2 = await patchStatus(token2, o1, { status: 'DELIVERED' });
    record('Second livreur cannot re-deliver the same order', again2.status === 403, `status=${again2.status}`);

    // --- Livreur cannot widen access with a delivery service filter ---
    const bypass = await apiRequest(`/orders?limit=200&deliveryServiceId=${serviceSingle}`, token1);
    const bypassIds = listIds(bypass.body);
    record(
      'Livreur deliveryServiceId filter cannot reach another service',
      !bypassIds.includes(o3) && !bypassIds.includes(o6),
      `ids=${bypassIds.join(',')}`
    );

    // --- Admin delivers: 0 / 1 / 2+ livreurs ---
    const livreursRes = await apiRequest(`/delivery/${serviceMulti}/livreurs`, adminToken);
    record(
      'GET /delivery/:id/livreurs lists the service livreurs',
      livreursRes.status === 200 && Array.isArray(livreursRes.body) && livreursRes.body.length === 2,
      `status=${livreursRes.status}, count=${livreursRes.body?.length}`
    );

    const required = await patchStatus(adminToken, o2, { status: 'DELIVERED' });
    record(
      'Admin must choose livreur when service has 2+ livreurs',
      required.status === 400 &&
        required.body?.code === 'DELIVERED_BY_REQUIRED' &&
        required.body?.livreurs?.length === 2,
      `status=${required.status}, code=${required.body?.code}`
    );

    const wrong = await patchStatus(adminToken, o2, { status: 'DELIVERED', deliveredByUserId: livreur3.id });
    record(
      'Admin cannot credit a livreur from another service',
      wrong.status === 400 && wrong.body?.code === 'DELIVERED_BY_INVALID',
      `status=${wrong.status}, code=${wrong.body?.code}`
    );

    const chosen = await patchStatus(adminToken, o2, { status: 'DELIVERED', deliveredByUserId: livreur2.id });
    record(
      'Admin chosen livreur is credited',
      chosen.status === 200 && chosen.body?.deliveredByUserId === livreur2.id,
      `status=${chosen.status}, deliveredBy=${chosen.body?.deliveredByUserId}`
    );

    const single = await patchStatus(adminToken, o3, { status: 'DELIVERED' });
    record(
      'Admin delivery on single-livreur service credits that livreur',
      single.status === 200 && single.body?.deliveredByUserId === livreur3.id,
      `status=${single.status}, deliveredBy=${single.body?.deliveredByUserId}`
    );

    const empty = await patchStatus(adminToken, o4, { status: 'DELIVERED' });
    record(
      'Admin delivery on service without livreur leaves deliveredBy empty',
      empty.status === 200 && empty.body?.deliveredByUserId === null,
      `status=${empty.status}, deliveredBy=${empty.body?.deliveredByUserId}`
    );

    // --- Finance filter + livreur stats ---
    const finance = await apiRequest(
      `/orders?limit=200&status=DELIVERED&deliveryServiceId=${serviceMulti}&deliveredByUserId=${livreur2.id}`,
      adminToken
    );
    const financeIds = listIds(finance.body);
    record(
      'Admin can filter delivered orders by livreur',
      financeIds.includes(o2) && !financeIds.includes(o1),
      `ids=${financeIds.join(',')}`
    );

    const stats2 = await apiRequest('/orders/livreur-stats', token2);
    record(
      'Livreur stats count only own deliveries and unpaid amount',
      stats2.status === 200 &&
        stats2.body?.deliveredMonth === 1 &&
        stats2.body?.unpaidCount === 1 &&
        stats2.body?.unpaidAmount === 1000,
      `delivered=${stats2.body?.deliveredMonth}, unpaid=${stats2.body?.unpaidCount}/${stats2.body?.unpaidAmount}`
    );

    // --- Leaving DELIVERED / changing service clears deliveredBy ---
    const back = await patchStatus(adminToken, o1, { status: 'PENDING' });
    record(
      'Leaving DELIVERED clears deliveredBy',
      back.status === 200 && back.body?.deliveredByUserId === null,
      `status=${back.status}, deliveredBy=${back.body?.deliveredByUserId}`
    );
    const reopened = await apiRequest('/orders?limit=200', token2);
    record('Order back to PENDING is visible again to all service livreurs', listIds(reopened.body).includes(o1));

    const moved = await apiRequest(`/orders/${o2}`, adminToken, {
      method: 'PATCH',
      body: JSON.stringify({ deliveryServiceId: serviceSingle }),
    });
    const movedRow = await prisma.order.findUnique({ where: { id: o2 }, select: { deliveredByUserId: true } });
    record(
      'Changing delivery service clears deliveredBy',
      moved.status === 200 && movedRow?.deliveredByUserId === null,
      `status=${moved.status}, deliveredBy=${movedRow?.deliveredByUserId}`
    );

    // --- Advanced edit can set / correct the livreur ---
    const fullUpdate = (id: number, extra: Record<string, unknown>) =>
      apiRequest(`/orders/${id}/full`, adminToken, {
        method: 'PUT',
        body: JSON.stringify({
          password: 'admin123456',
          customerName: `DeliveredBy Customer ${suffix}`,
          city: 'Casablanca',
          items: [],
          totalAmount: 1000,
          ...extra,
        }),
      });

    const fullRequired = await fullUpdate(o5, { deliveryServiceId: serviceMulti, status: 'DELIVERED' });
    record(
      'Advanced edit to DELIVERED requires livreur on 2+ service',
      fullRequired.status === 400 && fullRequired.body?.code === 'DELIVERED_BY_REQUIRED',
      `status=${fullRequired.status}, code=${fullRequired.body?.code}`
    );

    const fullSet = await fullUpdate(o5, {
      deliveryServiceId: serviceMulti,
      status: 'DELIVERED',
      deliveredByUserId: livreur1.id,
    });
    record(
      'Advanced edit sets deliveredBy',
      fullSet.status === 200 && fullSet.body?.deliveredByUserId === livreur1.id,
      `status=${fullSet.status}, deliveredBy=${fullSet.body?.deliveredByUserId}`
    );

    const fullCorrect = await fullUpdate(o5, {
      deliveryServiceId: serviceMulti,
      status: 'DELIVERED',
      deliveredByUserId: livreur2.id,
    });
    record(
      'Advanced edit corrects deliveredBy without leaving DELIVERED',
      fullCorrect.status === 200 && fullCorrect.body?.deliveredByUserId === livreur2.id,
      `status=${fullCorrect.status}, deliveredBy=${fullCorrect.body?.deliveredByUserId}`
    );

    const fullKeep = await fullUpdate(o5, { deliveryServiceId: serviceMulti, status: 'DELIVERED' });
    record(
      'Advanced edit without deliveredBy keeps the current livreur',
      fullKeep.status === 200 && fullKeep.body?.deliveredByUserId === livreur2.id,
      `status=${fullKeep.status}, deliveredBy=${fullKeep.body?.deliveredByUserId}`
    );

    // --- Payment is admin-only ---
    const livreurPay = await apiRequest(`/orders/${o6}/payment`, token1, {
      method: 'PATCH',
      body: JSON.stringify({ isPaid: true }),
    });
    record('Livreur cannot change payment', livreurPay.status === 403, `status=${livreurPay.status}`);

    const sales = await prisma.user.findFirst({ where: { role: UserRole.SALES, active: true } });
    if (sales) {
      const salesPay = await apiRequest(`/orders/${o6}/payment`, signToken(sales), {
        method: 'PATCH',
        body: JSON.stringify({ isPaid: true }),
      });
      record('Sales cannot change payment', salesPay.status === 403, `status=${salesPay.status}`);
    }

    const adminPay = await apiRequest(`/orders/${o6}/payment`, adminToken, {
      method: 'PATCH',
      body: JSON.stringify({ isPaid: true }),
    });
    record('Admin can change payment', adminPay.status === 200, `status=${adminPay.status}`);

    // --- A livreur has exactly one delivery service ---
    const twoServices = await apiRequest('/users', adminToken, {
      method: 'POST',
      body: JSON.stringify({
        name: `DeliveredBy Two ${suffix}`,
        email: `delivered-by-two-${suffix}@test.local`,
        password: 'delivered-by-test',
        role: 'LIVREUR',
        deliveryServiceIds: [serviceMulti, serviceSingle],
      }),
    });
    if (twoServices.status === 201 && twoServices.body?.id) userIds.push(twoServices.body.id);
    record('Livreur cannot be assigned to two services', twoServices.status === 400, `status=${twoServices.status}`);
  } catch (error) {
    console.error('Test setup/runtime error:', error);
    record('Test script execution', false, (error as Error).message);
  } finally {
    if (orderIds.length) {
      await prisma.orderFollowUp.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
      await prisma.activity.deleteMany({
        where: {
          createdAt: { gte: startedAt },
          OR: orderIds.flatMap((id) => [
            { description: { contains: `#${id} ` } },
            { description: { endsWith: `#${id}` } },
          ]),
        },
      });
    }
    if (userIds.length) {
      await prisma.activity.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.userDeliveryService.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    if (serviceIds.length) {
      await prisma.deliveryService.deleteMany({ where: { id: { in: serviceIds } } });
    }
    await prisma.$disconnect();

    const failed = results.filter((result) => !result.passed);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    if (failed.length > 0) process.exit(1);
  }
}

main();
