import { ensureInboxIndexes } from '@canteenq/messaging';
import {
  CheckpointModel,
  OrderFactModel,
  PaymentFactModel,
  ProjectionStateModel,
  SlotFactModel,
} from '../models/facts.model.js';
import { inboxCollection } from './collections.js';

/** Explicit index creation, run once before the service accepts traffic (autoIndex is off). */
export async function ensureIndexes(): Promise<void> {
  await OrderFactModel.createIndexes();
  await SlotFactModel.createIndexes();
  await PaymentFactModel.createIndexes();
  await ProjectionStateModel.createIndexes();
  await CheckpointModel.createIndexes();
  await ensureInboxIndexes(inboxCollection());
}
