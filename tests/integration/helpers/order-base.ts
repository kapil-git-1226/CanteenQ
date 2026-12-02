import type { SlotDto } from '@canteenq/contracts';
import mongoose from 'mongoose';
import { outboxCollection } from '../../../services/order-service/src/db/collections.js';
import { ensureIndexes } from '../../../services/order-service/src/db/indexes.js';
import { CounterModel } from '../../../services/order-service/src/models/counter.model.js';
import { OrderModel } from '../../../services/order-service/src/models/order.model.js';
import { SagaModel } from '../../../services/order-service/src/models/saga.model.js';
import { mongoUri, runId } from './env.js';

export const run = runId();
export const outletId = (label: string) => `o${run}${label}`;
export const userId = (label: string) => `u${run}${label}`;
export const PICKUP_SECRET = 'integration-test-pickup-secret-0123456789';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `waitFor` only polls while the callback returns undefined, so map false to undefined. */
export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(50);
  }
}

export async function pollAsync<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 10_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(100);
  }
}

export async function connectOrderDb(): Promise<void> {
  await mongoose.connect(mongoUri('order'), { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  await ensureIndexes();
}

/** Remove everything this run created: orders, sagas, counters and their outbox rows. */
export async function cleanupOrderDb(): Promise<void> {
  const orders = await OrderModel.find({ userId: new RegExp(`^u${run}`) }, { _id: 1 }).lean();
  const ids = orders.map((o) => o._id.toString());
  await outboxCollection().deleteMany({ 'payload.correlationId': { $in: ids } });
  await SagaModel.deleteMany({ orderId: { $in: ids } });
  await OrderModel.deleteMany({ userId: new RegExp(`^u${run}`) });
  await CounterModel.deleteMany({ _id: { $regex: `^o${run}` } });
  await mongoose.disconnect();
}

/** A fixed instant makes deadlines and the recovery worker deterministic. */
export const FIXED_NOW = new Date('2030-06-10T02:00:00.000Z');
export const FIXED_DATE = '2030-06-10';

export function fakeSlot(id: string, outlet: string, over: Partial<SlotDto> = {}): SlotDto {
  const startsAt = new Date(FIXED_NOW.getTime() + 3 * 3_600_000);
  return {
    id,
    outletId: outlet,
    serviceDate: FIXED_DATE,
    startTime: '12:00',
    endTime: '12:15',
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + 15 * 60_000).toISOString(),
    bookingClosesAt: new Date(startsAt.getTime() - 10 * 60_000).toISOString(),
    capacity: 10,
    held: 0,
    booked: 0,
    remaining: 10,
    status: 'open',
    crowd: 'quiet',
    bookable: true,
    unavailableReason: null,
    version: 1,
    ...over,
  };
}
