import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderModel } from '../../services/order-service/src/models/order.model.js';
import { SagaModel } from '../../services/order-service/src/models/saga.model.js';
import {
  FIXED_NOW,
  cleanupOrderDb,
  connectOrderDb,
  fakeSlot,
  makeOrderHarness,
  outletId,
  sampleItems,
  userId,
  type OrderHarness,
} from './helpers/order.js';

let h: OrderHarness;
let alice: string;
let bob: string;
const OUT = outletId('chk');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();

beforeAll(async () => {
  await connectOrderDb();
  h = await makeOrderHarness();
  alice = await h.bearer('student', userId('alice'));
  bob = await h.bearer('student', userId('bob'));
});
afterAll(cleanupOrderDb);
beforeEach(() => {
  h.setNow(FIXED_NOW);
  h.failSlotLookups.on = false;
  h.slots.set(slotId, fakeSlot(slotId, OUT));
});

const body = (over: Record<string, unknown> = {}) => ({
  outletId: OUT,
  slotId,
  items: [{ menuItemId: 'm1', qty: 2 }],
  paymentMethod: 'PAY_AT_COUNTER',
  ...over,
});
const post = (b: unknown, key: string | null = randomUUID(), auth = alice) => {
  const r = request(h.app).post('/api/v1/orders').set('Authorization', auth);
  return (key ? r.set('Idempotency-Key', key) : r).send(b as object);
};
const get = (path: string, auth = alice) => request(h.app).get(path).set('Authorization', auth);

describe('POST /orders', () => {
  it('accepts with 202 and starts a RUNNING saga with one slot.reserve command', async () => {
    const res = await post(body());
    expect(res.status).toBe(202);
    const { orderId, status, statusUrl } = res.body.data;
    expect(status).toBe('PENDING_CHECKOUT');
    expect(statusUrl).toBe(`/api/v1/orders/${orderId}`);
    const saga = await SagaModel.findOne({ orderId }).lean();
    expect(saga).toMatchObject({ kind: 'checkout', state: 'RUNNING', step: 'RESERVE_SLOT' });
    const cmds = await h.commandsFor(orderId);
    expect(cmds.map((c) => c.payload.type)).toEqual(['slot.reserve']);
    expect(cmds[0]!.payload.payload).toMatchObject({
      orderId,
      outletId: OUT,
      slotId,
      expiresAt: new Date(FIXED_NOW.getTime() + 600_000).toISOString(),
    });
  });

  it('caps the deadline at the slot booking cutoff', async () => {
    const id = hex();
    h.slots.set(
      id,
      fakeSlot(id, OUT, { bookingClosesAt: new Date(FIXED_NOW.getTime() + 300_000).toISOString() }),
    );
    const res = await post(body({ slotId: id }));
    expect(res.status).toBe(202);
    const [cmd] = await h.commandsFor(res.body.data.orderId, 'slot.reserve');
    expect(cmd!.payload.payload.expiresAt).toBe(
      new Date(FIXED_NOW.getTime() + 300_000).toISOString(),
    );
  });

  it('rejects a slot that closes too soon with SLOT_TOO_SOON', async () => {
    const id = hex();
    h.slots.set(
      id,
      fakeSlot(id, OUT, { bookingClosesAt: new Date(FIXED_NOW.getTime() + 30_000).toISOString() }),
    );
    const res = await post(body({ slotId: id }));
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('SLOT_TOO_SOON');
  });

  it('returns the same order for the same key and body, and 409 for a different body', async () => {
    const key = randomUUID();
    const a = await post(body(), key);
    const b = await post(body(), key);
    expect(b.status).toBe(202);
    expect(b.body.data.orderId).toBe(a.body.data.orderId);
    const c = await post(body({ items: [{ menuItemId: 'm1', qty: 3 }] }), key);
    expect(c.status).toBe(409);
    expect(c.body.error.details.reason).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('creates exactly one order from 20 parallel requests with one key', async () => {
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 20 }, () => post(body(), key)));
    expect(new Set(results.map((r) => r.status))).toEqual(new Set([202]));
    expect(new Set(results.map((r) => r.body.data.orderId)).size).toBe(1);
    expect(await OrderModel.countDocuments({ idempotencyKey: key })).toBe(1);
  });

  it('scopes an Idempotency-Key to the user', async () => {
    const key = randomUUID();
    const a = await post(body(), key, alice);
    const b = await post(body(), key, bob);
    expect(b.body.data.orderId).not.toBe(a.body.data.orderId);
  });

  it('validates the request', async () => {
    expect((await post(body(), null)).status).toBe(400);
    expect((await post(body(), 'not-a-uuid')).status).toBe(400);
    expect((await post(body({ items: [] }))).status).toBe(400);
    expect((await post(body({ items: [{ menuItemId: 'm1', qty: 11 }] }))).status).toBe(400);
    expect((await post(body({ extra: 1 }))).status).toBe(400);
    const online = await post(body({ paymentMethod: 'ONLINE' }));
    expect(online.status).toBe(400);
    expect(online.body.error.details.reason).toBe('ONLINE_PAYMENT_NOT_ENABLED');
  });

  it('sums duplicate items and rejects totals over 10 per item', async () => {
    const ok = await post(
      body({
        items: [
          { menuItemId: 'm1', qty: 4 },
          { menuItemId: 'm1', qty: 5 },
        ],
      }),
    );
    expect(ok.status).toBe(202);
    const order = await OrderModel.findById(ok.body.data.orderId).lean();
    expect(order!.items).toMatchObject([{ menuItemId: 'm1', qty: 9 }]);
    const bad = await post(
      body({
        items: [
          { menuItemId: 'm1', qty: 6 },
          { menuItemId: 'm1', qty: 6 },
        ],
      }),
    );
    expect(bad.status).toBe(400);
  });

  it('checks the slot: unknown 404, other outlet 400, unbookable 409, lookup failure 503', async () => {
    expect((await post(body({ slotId: hex() }))).status).toBe(404);
    expect((await post(body({ outletId: outletId('other') }))).status).toBe(400);
    const closed = hex();
    h.slots.set(closed, fakeSlot(closed, OUT, { bookable: false, unavailableReason: 'FULL' }));
    const res = await post(body({ slotId: closed }));
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('FULL');
    h.failSlotLookups.on = true;
    expect((await post(body())).status).toBe(503);
  });

  it('is student-only and needs authentication', async () => {
    const staff = await h.bearer('staff', userId('s'), OUT);
    expect((await post(body(), randomUUID(), staff)).status).toBe(403);
    expect((await request(h.app).post('/api/v1/orders').send(body())).status).toBe(401);
  });
});

describe('reading orders', () => {
  it('lets the owner see the order but hides it from other students', async () => {
    const created = await post(body());
    const id = created.body.data.orderId;
    const own = await get(`/api/v1/orders/${id}`);
    expect(own.status).toBe(200);
    expect(own.body.data.order).toMatchObject({ id, status: 'PENDING_CHECKOUT', pickupCode: null });
    expect((await get(`/api/v1/orders/${id}`, bob)).status).toBe(404);
    expect((await get('/api/v1/orders/nothex')).status).toBe(400);
  });

  it('restricts staff to their own outlet and never gives staff the pickup code', async () => {
    const id = (await post(body())).body.data.orderId;
    await h.driveToPlaced(id);
    const own = await h.bearer('staff', userId('s1'), OUT);
    const other = await h.bearer('staff', userId('s2'), outletId('zzz'));
    const admin = await h.bearer('admin', userId('adm'));
    expect((await get(`/api/v1/orders/${id}`, other)).status).toBe(403);
    for (const who of [own, admin]) {
      const res = await get(`/api/v1/orders/${id}`, who);
      expect(res.status).toBe(200);
      expect(res.body.data.order.pickupCode).toBeNull();
    }
  });

  it('lists only my orders with paging, newest first', async () => {
    const carol = await h.bearer('student', userId('carol'));
    for (let i = 0; i < 3; i++) await post(body(), randomUUID(), carol);
    const res = await get('/api/v1/orders/mine?limit=2', carol);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 2, total: 3 });
    const page2 = await get('/api/v1/orders/mine?limit=2&page=2', carol);
    expect(page2.body.data).toHaveLength(1);
  });
});

describe('placing an order', () => {
  it('places after both confirms: token, pricing, code for the owner only, sanitized event', async () => {
    const id = (await post(body())).body.data.orderId;
    await h.driveToPlaced(id, sampleItems());
    const res = await get(`/api/v1/orders/${id}`);
    const o = res.body.data.order;
    expect(o).toMatchObject({ status: 'PLACED', totalPaise: 3000, canCancel: true });
    expect(o.tokenNumber).toBeGreaterThan(0);
    expect(o.pickupCode).toMatch(/^[0-9A-Z]{24}$/);
    const stored = await OrderModel.findById(id).lean();
    expect(stored!.pickupCodeHash).toBe(createHash('sha256').update(o.pickupCode).digest('hex'));
    const [event] = await h.eventsFor(id, 'order.confirmed');
    expect(JSON.stringify(event)).not.toContain(o.pickupCode);
    expect(event!.payload.payload).toMatchObject({
      orderId: id,
      status: 'PLACED',
      tokenNumber: o.tokenNumber,
    });
  });

  it('hands out unique consecutive tokens under 30 parallel placements', async () => {
    const tokenOutlet = outletId('tok');
    const sid = hex();
    h.slots.set(sid, fakeSlot(sid, tokenOutlet));
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const r = await post(body({ outletId: tokenOutlet, slotId: sid }));
      ids.push(r.body.data.orderId);
    }
    await Promise.all(ids.map((id) => h.driveToPlaced(id)));
    const tokens = (await OrderModel.find({ _id: { $in: ids } }).lean()).map((o) => o.tokenNumber!);
    expect(tokens.sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
  });
});
