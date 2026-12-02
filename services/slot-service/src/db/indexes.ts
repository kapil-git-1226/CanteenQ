import { ensureInboxIndexes, ensureOutboxIndexes } from '@canteenq/messaging';
import { SlotConfigModel } from '../models/slot-config.model.js';
import { SlotReservationModel } from '../models/slot-reservation.model.js';
import { SlotModel } from '../models/slot.model.js';
import { inboxCollection, outboxCollection } from './collections.js';

/** Explicit index creation, run once before the service accepts traffic (autoIndex is off). */
export async function ensureIndexes(): Promise<void> {
  await SlotConfigModel.createIndexes();
  await SlotModel.createIndexes();
  await SlotReservationModel.createIndexes();
  await ensureOutboxIndexes(outboxCollection());
  await ensureInboxIndexes(inboxCollection());
}
