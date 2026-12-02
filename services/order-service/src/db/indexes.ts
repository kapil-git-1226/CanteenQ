import { ensureInboxIndexes, ensureOutboxIndexes } from '@canteenq/messaging';
import { CounterModel } from '../models/counter.model.js';
import { OrderModel } from '../models/order.model.js';
import { SagaModel } from '../models/saga.model.js';
import { inboxCollection, outboxCollection } from './collections.js';

/** Explicit index creation, run once before the service accepts traffic (autoIndex is off). */
export async function ensureIndexes(): Promise<void> {
  await OrderModel.createIndexes();
  await CounterModel.createIndexes();
  await SagaModel.createIndexes();
  await ensureOutboxIndexes(outboxCollection());
  await ensureInboxIndexes(inboxCollection());
}
