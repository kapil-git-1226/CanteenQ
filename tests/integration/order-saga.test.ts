import { randomUUID } from 'node:crypto';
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
const OUT = outletId('saga');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();

beforeAll(async () => {
  await connectOrderDb();
  h = await makeOrderHarness();
  alice = await h.bearer('student', userId('alice'));
  h.slots.set(slotId, fakeSlot(slotId, OUT));
});
afterAll(cleanupOrderDb);
beforeEach(() => h.setNow(FIXED_NOW));

const checkout = async (auth = alice): Promise<string> => {
  const res = await request(h.app)
    .post('/api/v1/orders')
    .set('Authorization', auth)
    .set('Idempotency-Key', randomUUID())
    .send({
      outletId: OUT,
      slotId,
      items: [{ menuItemId: 'm1', qty: 2 }],
      paymentMethod: 'PAY_AT_COUNTER',
    });
  expect(res.status).toBe(202);
  return res.body.data.orderId as string;
};
const order = (id: string) => OrderModel.findById(id).lean();
const saga = (id: string) => SagaModel.findOne({ orderId: id }).sort({ _id: -1 }).lean();
const types = async (id: string) => (await h.commandsFor(id)).map((c) => c.payload.type as string);

describe('checkout saga', () => {
  it('sends commands in order: slot, stock, then both confirms', async () => {
    const id = await checkout();
    expect(await types(id)).toEqual(['slot.reserve']);
    await h.slotReserved(id);
    expect(await types(id)).toEqual(['slot.reserve', 'inventory.reserve']);
    await h.invReserved(id, sampleItems());
    expect((await types(id)).sort()).toEqual(
      ['inventory.confirm', 'inventory.reserve', 'slot.confirm', 'slot.reserve'].sort(),
    );
    expect((await order(id))!.status).toBe('PENDING_CHECKOUT');
    await h.reply(id, { type: 'slot.confirmed' });
    expect((await order(id))!.status).toBe('PENDING_CHECKOUT');
    await h.reply(id, { type: 'inventory.confirmed' });
    expect((await order(id))!.status).toBe('PLACED');
    expect((await saga(id))!.state).toBe('COMPLETED');
  });

  it('ignores duplicate, stale and unknown-order replies', async () => {
    const id = await checkout();
    await h.slotReserved(id);
    const before = await types(id);
    await h.slotReserved(id); // duplicate
    await h.reply(id, { type: 'inventory.confirmed' }); // out of order
    await h.reply(randomUUID().replace(/-/g, '').slice(0, 24), { type: 'slot.reserved' });
    expect(await types(id)).toEqual(before);
    expect((await saga(id))!.step).toBe('RESERVE_STOCK');
  });

  it('releases both resources on a slot failure, and fails only after both acks', async () => {
    const id = await checkout();
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_FULL' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    expect((await types(id)).filter((t) => t.endsWith('.release')).sort()).toEqual([
      'inventory.release',
      'slot.release',
    ]);
    await h.reply(id, { type: 'slot.released' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    await h.reply(id, { type: 'inventory.released' });
    const o = await order(id);
    expect(o).toMatchObject({ status: 'FAILED', failureReason: 'SLOT_FULL' });
    expect(await h.eventsFor(id, 'order.failed')).toHaveLength(1);
    expect(o!.tokenNumber ?? null).toBeNull();
  });

  it('fails with INSUFFICIENT_STOCK after the slot was reserved', async () => {
    const id = await checkout();
    await h.slotReserved(id);
    await h.reply(id, { type: 'inventory.reservation_failed', reasonCode: 'INSUFFICIENT_STOCK' });
    await h.reply(id, { type: 'inventory.released' });
    await h.reply(id, { type: 'slot.released' });
    expect(await order(id)).toMatchObject({
      status: 'FAILED',
      failureReason: 'INSUFFICIENT_STOCK',
    });
  });

  it('maps an unrecognised failure code to UNKNOWN', async () => {
    const id = await checkout();
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'WEIRD' });
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.failureReason).toBe('UNKNOWN');
  });
});

describe('recovery', () => {
  it('re-sends an unanswered command with the same operationId', async () => {
    const id = await checkout();
    h.setNow(new Date(FIXED_NOW.getTime() + 20_000));
    await h.recovery.tick();
    const reserves = await h.commandsFor(id, 'slot.reserve');
    expect(reserves).toHaveLength(2);
    expect(reserves[0]!.payload.payload.operationId).toBe(reserves[1]!.payload.payload.operationId);
  });

  it('does not re-send before the step timeout', async () => {
    const id = await checkout();
    h.setNow(new Date(FIXED_NOW.getTime() + 5_000));
    await h.recovery.tick();
    expect(await h.commandsFor(id, 'slot.reserve')).toHaveLength(1);
  });

  it('compensates a checkout past its deadline with CHECKOUT_TIMEOUT', async () => {
    const id = await checkout();
    h.setNow(new Date(FIXED_NOW.getTime() + 601_000));
    await h.recovery.tick();
    expect((await order(id))!.status).toBe('COMPENSATING');
    expect((await types(id)).filter((t) => t.endsWith('.release'))).toHaveLength(2);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect(await order(id)).toMatchObject({ status: 'FAILED', failureReason: 'CHECKOUT_TIMEOUT' });
  });

  it('flags unacknowledged compensation for review, and late acks still resolve it', async () => {
    const id = await checkout();
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_FULL' });
    let t = FIXED_NOW.getTime();
    for (let i = 0; i < 6; i++) {
      t += 120_000;
      h.setNow(new Date(t));
      await h.recovery.tick();
    }
    expect((await saga(id))!.state).toBe('NEEDS_REVIEW');
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('FAILED');
  });
});

describe('cancellation', () => {
  const placed = async () => {
    const id = await checkout();
    await h.driveToPlaced(id);
    return id;
  };
  const cancel = (id: string, auth = alice) =>
    request(h.app).post(`/api/v1/orders/${id}/cancel`).set('Authorization', auth);

  it('sends both releases and cancels only after both acks', async () => {
    const id = await placed();
    const res = await cancel(id);
    expect(res.status).toBe(202);
    expect(res.body.data.order.status).toBe('CANCEL_PENDING');
    expect((await types(id)).filter((x) => x.endsWith('.release')).sort()).toEqual([
      'inventory.release',
      'slot.release',
    ]);
    await h.reply(id, { type: 'slot.released' });
    expect((await order(id))!.status).toBe('CANCEL_PENDING');
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('CANCELLED');
    expect(await h.eventsFor(id, 'order.cancelled')).toHaveLength(1);
  });

  it('is idempotent when repeated', async () => {
    const id = await placed();
    await cancel(id);
    const again = await cancel(id);
    expect(again.status).toBe(202);
    expect((await types(id)).filter((x) => x === 'slot.release')).toHaveLength(1);
  });

  it('rejects other students, unplaced orders and kitchen-accepted orders', async () => {
    const id = await placed();
    const bob = await h.bearer('student', userId('bob'));
    expect((await cancel(id, bob)).status).toBe(404);
    const pending = await checkout();
    const res = await cancel(pending);
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('ORDER_NOT_CANCELLABLE');
    await OrderModel.updateOne({ _id: id }, { status: 'ACCEPTED' });
    expect((await cancel(id)).status).toBe(409);
  });

  it('lets exactly one of cancel and acceptance win a race', async () => {
    const id = await placed();
    const accept = OrderModel.updateOne({ _id: id, status: 'PLACED' }, { status: 'ACCEPTED' });
    const [c, a] = await Promise.all([cancel(id), accept]);
    const final = (await order(id))!.status;
    if (a.modifiedCount === 1) {
      expect(c.status).toBe(409);
      expect(final).toBe('ACCEPTED');
    } else {
      expect(c.status).toBe(202);
      expect(final).toBe('CANCEL_PENDING');
    }
  });
});
