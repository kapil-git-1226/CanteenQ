import { randomUUID } from 'node:crypto';
import type { Logger } from '@canteenq/logger';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { outboxCollection } from '../../services/order-service/src/db/collections.js';
import { OrderModel } from '../../services/order-service/src/models/order.model.js';
import { SagaModel } from '../../services/order-service/src/models/saga.model.js';
import { SagaWatchdog } from '../../services/order-service/src/workers/saga-watchdog.worker.js';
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
} from '../integration/helpers/order.js';

let h: OrderHarness;
let alice: string;
const OUT = outletId('flt');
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

const checkout = async (harness: OrderHarness = h): Promise<string> => {
  const res = await request(harness.app)
    .post('/api/v1/orders')
    .set('Authorization', alice)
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
const types = async (id: string) => (await h.commandsFor(id)).map((c) => c.payload.type);
const releases = async (id: string) =>
  (await types(id)).filter((t) => t.endsWith('.release')).sort();

describe('process crash after a durable state change', () => {
  it('a restarted service (new service graph, same database) finishes the saga', async () => {
    const id = await checkout();
    await h.slotReserved(id);
    // "Crash": throw away the first service graph. Everything needed is in MongoDB.
    const restarted = await makeOrderHarness();
    await restarted.invReserved(id, sampleItems());
    await restarted.reply(id, { type: 'slot.confirmed' });
    await restarted.reply(id, { type: 'inventory.confirmed' });
    expect((await order(id))!.status).toBe('PLACED');
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(1);
  });

  it('a restarted recovery worker re-sends what was never answered, with the same operation id', async () => {
    const id = await checkout();
    const restarted = await makeOrderHarness({ fixedNow: new Date(FIXED_NOW.getTime() + 20_000) });
    await restarted.recovery.tick();
    const reserves = await h.commandsFor(id, 'slot.reserve');
    expect(reserves).toHaveLength(2);
    expect(new Set(reserves.map((r) => r.payload.payload['operationId'])).size).toBe(1);
  });
});

describe('replies that arrive out of order or twice', () => {
  it('ignores a stock reply that overtakes the slot reply, then completes when it is redelivered', async () => {
    const id = await checkout();
    await h.invReserved(id, sampleItems()); // too early: the slot is not reserved yet
    expect(await types(id)).toEqual(['slot.reserve']);
    await h.slotReserved(id);
    await h.invReserved(id, sampleItems()); // the redelivery
    await h.reply(id, { type: 'slot.confirmed' });
    await h.reply(id, { type: 'inventory.confirmed' });
    await h.reply(id, { type: 'inventory.confirmed' }); // duplicate after completion
    expect((await order(id))!.status).toBe('PLACED');
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(1);
  });
});

describe('failures in the confirm step', () => {
  it('releases both resources when one confirmation fails after the other succeeded', async () => {
    const id = await checkout();
    await h.slotReserved(id);
    await h.invReserved(id, sampleItems());
    await h.reply(id, { type: 'slot.confirmed' });
    await h.reply(id, { type: 'inventory.reservation_failed', reasonCode: 'RESERVATION_EXPIRED' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    // The slot was already confirmed, and it is released too: nothing stays booked.
    expect(await releases(id)).toEqual(['inventory.release', 'slot.release']);
    await h.reply(id, { type: 'slot.released' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    await h.reply(id, { type: 'inventory.released' });
    expect(await order(id)).toMatchObject({
      status: 'FAILED',
      failureReason: 'RESERVATION_EXPIRED',
    });
    expect((await order(id))!.tokenNumber ?? null).toBeNull();
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(0);
    expect(await h.eventsFor(id, 'order.failed')).toHaveLength(1);
  });

  it('treats an expired hold as a failure and compensates', async () => {
    const id = await checkout();
    await h.slotReserved(id);
    await h.reply(id, { type: 'slot.expired' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    expect(await releases(id)).toEqual(['inventory.release', 'slot.release']);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('FAILED');
  });
});

describe('compensation that is never acknowledged', () => {
  const logger = (): Logger & { error: ReturnType<typeof vi.fn> } =>
    ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }) as never;

  it('is flagged for review and reported by the watchdog, and late acknowledgements resolve it', async () => {
    const log = logger();
    const watchdog = () =>
      new SagaWatchdog(h.services.sagas, outboxCollection(), log, 1_000, 900_000);
    const before = await watchdog().check();

    const id = await checkout();
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_FULL' });
    let t = FIXED_NOW.getTime();
    for (let i = 0; i < 6; i++) {
      t += 120_000;
      h.setNow(new Date(t));
      await h.recovery.tick();
    }
    expect((await SagaModel.findOne({ orderId: id }).lean())!.state).toBe('NEEDS_REVIEW');
    expect((await order(id))!.status).toBe('COMPENSATING'); // never reported as released

    const flagged = await watchdog().check();
    // Other unfinished orders from this file may have been flagged by the same recovery passes.
    expect(flagged.needsReview).toBeGreaterThanOrEqual(before.needsReview + 1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ needsReview: expect.any(Number) }),
      expect.stringContaining('ALERT'),
    );

    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('FAILED');
    expect((await watchdog().check()).needsReview).toBe(flagged.needsReview - 1);
  });

  it('reports a saga that is still active long after its deadline as stale', async () => {
    const log = logger();
    const id = await checkout();
    const watchdog = new SagaWatchdog(h.services.sagas, outboxCollection(), log, 1_000, 900_000);
    const fresh = await watchdog.check();
    await SagaModel.collection.updateOne(
      { orderId: id },
      { $set: { createdAt: new Date(Date.now() - 3_600_000) } },
    );
    const aged = await watchdog.check();
    expect(aged.stale).toBeGreaterThanOrEqual(fresh.stale + 1);
    expect(aged.oldestActiveAgeMs).toBeGreaterThanOrEqual(3_600_000);
    expect(log.error).toHaveBeenCalled();
  });
});
