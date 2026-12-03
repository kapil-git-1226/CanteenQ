import { randomUUID } from 'node:crypto';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderModel } from '../../services/order-service/src/models/order.model.js';
import { NoShowWorker } from '../../services/order-service/src/workers/no-show.worker.js';
import {
  FIXED_NOW,
  cleanupOrderDb,
  connectOrderDb,
  fakeSlot,
  makeOrderHarness,
  outletId,
  userId,
  type OrderHarness,
} from './helpers/order.js';

let h: OrderHarness;
let alice: string;
let bob: string;
let staff: string;
let otherStaff: string;
let admin: string;
const OUT = outletId('kit');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();

beforeAll(async () => {
  await connectOrderDb();
  h = await makeOrderHarness();
  h.slots.set(slotId, fakeSlot(slotId, OUT));
  alice = await h.bearer('student', userId('alice'));
  bob = await h.bearer('student', userId('bob'));
  staff = await h.bearer('staff', userId('st1'), OUT);
  otherStaff = await h.bearer('staff', userId('st2'), outletId('elsewhere'));
  admin = await h.bearer('admin', userId('adm'));
});
afterAll(cleanupOrderDb);
beforeEach(() => h.setNow(FIXED_NOW));

const api = (method: 'get' | 'post' | 'patch', path: string, auth: string) =>
  request(h.app)[method](`/api/v1${path}`).set('Authorization', auth);

/** A PLACED order owned by `owner`. */
async function placed(owner = alice): Promise<string> {
  const res = await request(h.app)
    .post('/api/v1/orders')
    .set('Authorization', owner)
    .set('Idempotency-Key', randomUUID())
    .send({
      outletId: OUT,
      slotId,
      items: [{ menuItemId: 'm1', qty: 2 }],
      paymentMethod: 'PAY_AT_COUNTER',
    });
  const id = res.body.data.orderId as string;
  await h.driveToPlaced(id);
  return id;
}
const get = async (id: string, auth = staff) =>
  (await api('get', `/orders/${id}`, auth)).body.data.order;
const setStatus = (id: string, status: string, expectedVersion: number, auth = staff) =>
  api('patch', `/orders/${id}/status`, auth).send({ status, expectedVersion });

/** PLACED -> READY through the real endpoints. Returns the READY order. */
async function toReady(id: string) {
  let o = await get(id);
  for (const s of ['ACCEPTED', 'PREPARING', 'READY']) {
    const res = await setStatus(id, s, o.version);
    expect(res.status).toBe(200);
    o = res.body.data.order;
  }
  return o;
}

describe('kitchen status', () => {
  it('moves PLACED to READY one step at a time, with an event for each step and no pickup code for staff', async () => {
    const id = await placed();
    const start = await get(id);
    const a = await setStatus(id, 'ACCEPTED', start.version);
    expect(a.status).toBe(200);
    expect(a.body.data.order).toMatchObject({
      status: 'ACCEPTED',
      version: start.version + 1,
      pickupCode: null,
    });
    const p = await setStatus(id, 'PREPARING', a.body.data.order.version);
    const r = await setStatus(id, 'READY', p.body.data.order.version);
    expect(r.body.data.order).toMatchObject({ status: 'READY', canCancel: false });
    expect(r.body.data.order.readyAt).toBeTruthy();
    for (const t of ['order.accepted', 'order.preparing', 'order.ready']) {
      expect(await h.eventsFor(id, t)).toHaveLength(1);
    }
    expect(JSON.stringify(await h.eventsFor(id, 'order.ready'))).not.toMatch(/pickupCode/);
  });

  it('refuses skipped steps and stale versions without changing the order', async () => {
    const id = await placed();
    const o = await get(id);
    const skip = await setStatus(id, 'READY', o.version);
    expect(skip.status).toBe(409);
    expect(skip.body.error.details.reason).toBe('INVALID_TRANSITION');
    const stale = await setStatus(id, 'ACCEPTED', o.version + 5);
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.reason).toBe('STALE_VERSION');
    expect((await get(id)).status).toBe('PLACED');
  });

  it('is limited to staff of the order outlet and admins', async () => {
    const id = await placed();
    const o = await get(id);
    expect((await setStatus(id, 'ACCEPTED', o.version, alice)).status).toBe(403);
    expect((await setStatus(id, 'ACCEPTED', o.version, otherStaff)).status).toBe(403);
    expect((await api('patch', `/orders/${id}/status`, 'Bearer nope').send({})).status).toBe(401);
    expect((await setStatus(id, 'ACCEPTED', o.version, admin)).status).toBe(200);
  });

  it('lets exactly one of cancel and accept win, through the real endpoints', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await placed();
      const o = await get(id);
      const [cancel, accept] = await Promise.all([
        api('post', `/orders/${id}/cancel`, alice),
        setStatus(id, 'ACCEPTED', o.version),
      ]);
      const wins = [cancel.status === 202, accept.status === 200].filter(Boolean).length;
      expect(wins).toBe(1);
      const final = (await get(id)).status;
      expect(final).toBe(accept.status === 200 ? 'ACCEPTED' : 'CANCEL_PENDING');
    }
  });
});

describe('kitchen list and public display', () => {
  it('lists the day for the outlet, never pending checkouts, and filters by status and window', async () => {
    const pendingRes = await request(h.app)
      .post('/api/v1/orders')
      .set('Authorization', bob)
      .set('Idempotency-Key', randomUUID())
      .send({
        outletId: OUT,
        slotId,
        items: [{ menuItemId: 'm1', qty: 1 }],
        paymentMethod: 'PAY_AT_COUNTER',
      });
    const pendingId = pendingRes.body.data.orderId as string;
    const id = await placed();
    const list = await api('get', `/staff/orders?outletId=${OUT}`, staff);
    expect(list.status).toBe(200);
    const ids = list.body.data.map((o: { id: string }) => o.id);
    expect(ids).toContain(id);
    expect(ids).not.toContain(pendingId);
    expect(list.body.data.every((o: { pickupCode: unknown }) => o.pickupCode === null)).toBe(true);

    const placedOnly = await api('get', `/staff/orders?outletId=${OUT}&status=READY`, staff);
    expect(placedOnly.body.data.map((o: { id: string }) => o.id)).not.toContain(id);
    const inSlot = await api('get', `/staff/orders?outletId=${OUT}&slotId=${hex()}`, staff);
    expect(inSlot.body.data).toEqual([]);
    expect((await api('get', `/staff/orders?outletId=${OUT}`, otherStaff)).status).toBe(403);
    expect((await api('get', `/staff/orders?outletId=${OUT}`, alice)).status).toBe(403);
  });

  it('shows only token numbers on the public screen, and needs no sign-in', async () => {
    const id = await placed();
    const ready = await toReady(id);
    const res = await request(h.app).get(`/api/v1/display/outlets/${OUT}/tokens`);
    expect(res.status).toBe(200);
    expect(res.body.data.ready).toContain(ready.tokenNumber);
    expect(Object.keys(res.body.data).sort()).toEqual([
      'outletId',
      'preparing',
      'ready',
      'serviceDate',
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/userId|pickupCode|items/);
  });
});

describe('pickup', () => {
  it('needs READY and a recorded counter payment, then hands over exactly once', async () => {
    const id = await placed();
    const early = await get(id);
    const code = (await get(id, alice)).pickupCode as string;
    const tooSoon = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: early.version,
      code,
    });
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.error.details.reason).toBe('NOT_READY');

    const ready = await toReady(id);
    const unpaid = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: ready.version,
      code,
    });
    expect(unpaid.body.error.details.reason).toBe('PAYMENT_DUE');

    const stalePay = await api('post', `/staff/orders/${id}/counter-payment`, staff).send({
      expectedVersion: ready.version + 3,
    });
    expect(stalePay.status).toBe(409);
    const paid = await api('post', `/staff/orders/${id}/counter-payment`, staff).send({
      expectedVersion: ready.version,
    });
    expect(paid.body.data.order).toMatchObject({
      paymentRecorded: true,
      version: ready.version + 1,
    });
    const again = await api('post', `/staff/orders/${id}/counter-payment`, staff).send({
      expectedVersion: ready.version,
    });
    expect(again.status).toBe(200); // idempotent
    expect(again.body.data.order.version).toBe(ready.version + 1);

    const wrong = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: paid.body.data.order.version,
      code: 'Z'.repeat(24),
    });
    expect(wrong.status).toBe(404);
    const ok = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: paid.body.data.order.version,
      token: ready.tokenNumber,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.order).toMatchObject({ status: 'PICKED_UP' });
    expect(ok.body.data.order.pickedUpAt).toBeTruthy();
    expect(await h.eventsFor(id, 'order.picked_up')).toHaveLength(1);

    const dup = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: ok.body.data.order.version,
      code,
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.reason).toBe('ALREADY_PICKED_UP');
    expect(await h.eventsFor(id, 'order.picked_up')).toHaveLength(1);
  });

  it('two staff picking up at once: exactly one wins', async () => {
    const id = await placed();
    const ready = await toReady(id);
    const code = (await get(id, alice)).pickupCode as string;
    const paid = await api('post', `/staff/orders/${id}/counter-payment`, staff).send({
      expectedVersion: ready.version,
    });
    const v = paid.body.data.order.version;
    const results = await Promise.all([
      api('post', `/staff/orders/${id}/pickup`, staff).send({ expectedVersion: v, code }),
      api('post', `/staff/orders/${id}/pickup`, admin).send({ expectedVersion: v, code }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await h.eventsFor(id, 'order.picked_up')).toHaveLength(1);
  });

  it('previews an order by token or by QR code without changing it, and scopes it to the outlet', async () => {
    const id = await placed();
    const ready = await toReady(id);
    const code = (await get(id, alice)).pickupCode as string;
    const byToken = await api('post', '/staff/orders/verify-pickup', staff).send({
      outletId: OUT,
      token: ready.tokenNumber,
    });
    expect(byToken.status).toBe(200);
    expect(byToken.body.data).toMatchObject({ canPickUp: false, blocker: 'PAYMENT_DUE' });
    expect(byToken.body.data.order.id).toBe(id);
    const byCode = await api('post', '/staff/orders/verify-pickup', staff).send({
      outletId: OUT,
      code,
    });
    expect(byCode.body.data.order.id).toBe(id);
    expect((await get(id)).version).toBe(ready.version); // nothing changed

    expect(
      (await api('post', '/staff/orders/verify-pickup', otherStaff).send({ outletId: OUT, code }))
        .status,
    ).toBe(403);
    expect(
      (
        await api('post', '/staff/orders/verify-pickup', staff).send({
          outletId: OUT,
          token: 99999,
        })
      ).status,
    ).toBe(404);
    expect(
      (await api('post', '/staff/orders/verify-pickup', staff).send({ outletId: OUT })).status,
    ).toBe(400);
    expect(
      (
        await api('post', '/staff/orders/verify-pickup', staff).send({
          outletId: OUT,
          token: 1,
          code,
        })
      ).status,
    ).toBe(400);
  });
});

describe('check-in', () => {
  it('records the first arrival only, for the owner or outlet staff', async () => {
    const id = await placed();
    const first = await api('post', `/orders/${id}/check-in`, alice);
    expect(first.status).toBe(200);
    const at = first.body.data.order.checkInAt as string;
    expect(at).toBeTruthy();
    h.setNow(new Date(FIXED_NOW.getTime() + 600_000));
    const second = await api('post', `/orders/${id}/check-in`, staff);
    expect(second.body.data.order.checkInAt).toBe(at);
    expect((await api('post', `/orders/${id}/check-in`, bob)).status).toBe(404);
    expect((await api('post', `/orders/${id}/check-in`, otherStaff)).status).toBe(403);
  });
});

describe('no-show', () => {
  const worker = () =>
    new NoShowWorker(
      h.services.orders,
      h.services.events,
      createLogger({ service: 'ns', level: 'silent' }),
      1_000,
      900_000,
      50,
      h.now,
    );
  const pastGrace = () => new Date(FIXED_NOW.getTime() + 3 * 3_600_000 + 15 * 60_000 + 16 * 60_000);

  it('marks a READY order no-show only after the window ends plus the grace, once, keeping stock and slot', async () => {
    const id = await placed();
    await toReady(id);
    const commandsBefore = (await h.commandsFor(id)).length;
    h.setNow(new Date(FIXED_NOW.getTime() + 3 * 3_600_000 + 15 * 60_000 + 5 * 60_000)); // 5 min after the window
    await worker().tick();
    expect((await get(id)).status).toBe('READY');

    h.setNow(pastGrace());
    await worker().tick();
    await worker().tick();
    const o = await OrderModel.findById(id).lean();
    expect(o).toMatchObject({ status: 'NO_SHOW' });
    expect(o!.noShowAt).toBeTruthy();
    expect(await h.eventsFor(id, 'order.no_show')).toHaveLength(1);
    // Prepared food is never returned: no release command was sent.
    expect((await h.commandsFor(id)).length).toBe(commandsBefore);
    expect((await h.commandsFor(id)).map((c) => c.payload.type)).not.toContain('inventory.release');

    const late = await api('post', `/staff/orders/${id}/pickup`, staff).send({
      expectedVersion: o!.version,
      token: o!.tokenNumber,
    });
    expect(late.status).toBe(409);
    expect(late.body.error.details.reason).toBe('NOT_COLLECTABLE');
  });

  it('never marks an order that is not READY, and a pickup that wins is not turned into a no-show', async () => {
    const notReady = await placed();
    await OrderModel.updateOne({ _id: notReady }, { status: 'PREPARING' });
    const id = await placed();
    const ready = await toReady(id);
    const paid = await api('post', `/staff/orders/${id}/counter-payment`, staff).send({
      expectedVersion: ready.version,
    });
    h.setNow(pastGrace());
    const [pickup] = await Promise.all([
      api('post', `/staff/orders/${id}/pickup`, staff).send({
        expectedVersion: paid.body.data.order.version,
        token: ready.tokenNumber,
      }),
      worker().tick(),
    ]);
    const final = (await get(id)).status;
    if (pickup.status === 200) {
      expect(final).toBe('PICKED_UP');
      expect(await h.eventsFor(id, 'order.no_show')).toHaveLength(0);
    } else {
      expect(final).toBe('NO_SHOW');
      expect(await h.eventsFor(id, 'order.picked_up')).toHaveLength(0);
    }
    expect((await get(notReady)).status).toBe('PREPARING');
  });
});
