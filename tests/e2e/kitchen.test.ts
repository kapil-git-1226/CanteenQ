import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GATEWAY, call, checkout, createFixture, login, settle, type Fixture } from './helpers.js';

let admin: string;
let alice: string; // student1
let bob: string; // student2
let staff: string;
let demoStaff: string; // staff of main-canteen, not of the fixture outlet
let fx: Fixture;
const sockets: Socket[] = [];

async function connect(token: string): Promise<Socket> {
  const s = io(GATEWAY, { transports: ['websocket'], auth: { token }, reconnection: false });
  sockets.push(s);
  await new Promise<void>((resolve, reject) => {
    s.on('connect', () => resolve());
    s.on('connect_error', (e) => reject(e));
  });
  return s;
}
const join = (s: Socket, event: string, payload: unknown) =>
  new Promise<{ ok: boolean; error?: string }>((resolve) => s.emit(event, payload, resolve));
const nextStatus = (s: Socket, status: string) =>
  new Promise<{ at: number; payload: { status: string; version: number } }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no order:status ${status} within 5s`)), 5_000);
    s.on('order:status', (payload: { status: string; version: number }) => {
      if (payload.status !== status) return;
      clearTimeout(timer);
      resolve({ at: Date.now(), payload });
    });
  });

beforeAll(async () => {
  admin = await login('admin@canteenq.local');
  alice = await login('student1@canteenq.local');
  bob = await login('student2@canteenq.local');
  demoStaff = await login('staff@canteenq.local');
  fx = await createFixture(admin, 'kitchen');
  const email = `staff-${randomUUID().slice(0, 8)}@e2e.test`;
  const password = `Kitchen-${randomUUID().slice(0, 8)}9`;
  const created = await call('POST', '/admin/staff', admin, {
    name: 'E2E Kitchen',
    email,
    password,
    outletId: fx.outletId,
  });
  if (created.status !== 201) throw new Error(`staff create failed: HTTP ${created.status}`);
  const res = await call('POST', '/auth/login', null, { email, password });
  staff = res.body.data.accessToken as string;
});
afterAll(() => {
  for (const s of sockets) s.close();
});

describe('kitchen to student, through the gateway and real services', () => {
  it('walks an order from placed to picked up with live updates and a verified pickup', async () => {
    const placed = await checkout(alice, {
      outletId: fx.outletId,
      slotId: fx.slotIds[0]!,
      items: [{ menuItemId: fx.itemId, qty: 2 }],
    });
    expect(placed.status).toBe(202);
    const id = placed.body.data.orderId as string;
    const order = await settle(alice, id);
    expect(order.status).toBe('PLACED');

    const socket = await connect(alice);
    expect(await join(socket, 'order:join', { orderId: id })).toEqual({ ok: true });

    // The kitchen sees the confirmed order, scoped to its outlet.
    const board = await call(
      'GET',
      `/staff/orders?outletId=${fx.outletId}&serviceDate=${order.serviceDate}`,
      staff,
    );
    expect(board.status).toBe(200);
    expect(board.body.data.map((o: { id: string }) => o.id)).toContain(id);

    let version = order.version as number;
    const latencies: number[] = [];
    for (const status of ['ACCEPTED', 'PREPARING', 'READY']) {
      const seen = nextStatus(socket, status);
      const t0 = Date.now();
      const res = await call('PATCH', `/orders/${id}/status`, staff, {
        status,
        expectedVersion: version,
      });
      expect(res.status).toBe(200);
      const event = await seen;
      latencies.push(event.at - t0);
      expect(event.payload.status).toBe(status);
      version = res.body.data.order.version as number;
    }
    // Measured locally, not a promise about production: the update reaches the student well inside
    // a few seconds without any refresh.
    console.log(`order:status latency ms (accepted, preparing, ready): ${latencies.join(', ')}`);
    expect(Math.max(...latencies)).toBeLessThan(3_000);

    // The public screen shows today's tokens only (this order is for tomorrow's slot) and exposes
    // nothing beyond token numbers.
    const display = await fetch(`${GATEWAY}/api/v1/display/outlets/${fx.outletId}/tokens`);
    const screen = (await display.json()) as { data: Record<string, unknown> };
    expect(Object.keys(screen.data).sort()).toEqual([
      'outletId',
      'preparing',
      'ready',
      'serviceDate',
    ]);

    // Verify by the student's QR code, take the payment, hand over exactly once.
    const mine = await call('GET', `/orders/${id}`, alice);
    const code = mine.body.data.order.pickupCode as string;
    expect(code).toMatch(/^[0-9A-Z]{24}$/);
    const preview = await call('POST', '/staff/orders/verify-pickup', staff, {
      outletId: fx.outletId,
      code,
    });
    expect(preview.body.data).toMatchObject({ canPickUp: false, blocker: 'PAYMENT_DUE' });
    const paid = await call('POST', `/staff/orders/${id}/counter-payment`, staff, {
      expectedVersion: version,
    });
    expect(paid.status).toBe(200);
    const historyPath = '/orders/mine?status=PICKED_UP';
    const beforePickup = await call('GET', historyPath, alice);
    expect(beforePickup.status).toBe(200);
    expect(beforePickup.body.data).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id })]),
    );

    const picked = await call('POST', `/staff/orders/${id}/pickup`, staff, {
      expectedVersion: paid.body.data.order.version,
      code,
    });
    expect(picked.status).toBe(200);
    expect(picked.body.data.order.status).toBe('PICKED_UP');
    const history = await call('GET', historyPath, alice);
    expect(history.status).toBe(200);
    expect(history.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id, status: 'PICKED_UP', paymentStatus: 'PAID_AT_COUNTER' }),
      ]),
    );
    const again = await call('POST', `/staff/orders/${id}/pickup`, staff, {
      expectedVersion: picked.body.data.order.version,
      code,
    });
    expect(again.status).toBe(409);
    expect((await call('GET', `/orders/${id}`, alice)).body.data.order.status).toBe('PICKED_UP');
  });

  it('keeps other students and other outlets out', async () => {
    const placed = await checkout(alice, {
      outletId: fx.outletId,
      slotId: fx.slotIds[1]!,
      items: [{ menuItemId: fx.itemId, qty: 1 }],
    });
    const id = placed.body.data.orderId as string;
    const order = await settle(alice, id);
    expect((await call('GET', `/orders/${id}`, bob)).status).toBe(404);
    const bobSocket = await connect(bob);
    expect(await join(bobSocket, 'order:join', { orderId: id })).toEqual({
      ok: false,
      error: 'NOT_FOUND',
    });
    expect(await join(bobSocket, 'outlet:join', { outletId: fx.outletId })).toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
    const status = await call('PATCH', `/orders/${id}/status`, demoStaff, {
      status: 'ACCEPTED',
      expectedVersion: order.version,
    });
    expect(status.status).toBe(403);
    expect((await call('GET', `/staff/orders?outletId=${fx.outletId}`, demoStaff)).status).toBe(
      403,
    );
    expect((await call('GET', `/staff/orders?outletId=${fx.outletId}`, alice)).status).toBe(403);
    // Cancelling and accepting cannot both win.
    const [cancel, accept] = await Promise.all([
      call('POST', `/orders/${id}/cancel`, alice),
      call('PATCH', `/orders/${id}/status`, staff, {
        status: 'ACCEPTED',
        expectedVersion: order.version,
      }),
    ]);
    expect([cancel.status === 202, accept.status === 200].filter(Boolean)).toHaveLength(1);
  });

  it('refuses a socket without a valid token', async () => {
    await expect(connect('not-a-token')).rejects.toThrow(/UNAUTHENTICATED/);
  });
});
