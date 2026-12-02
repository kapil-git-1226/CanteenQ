import { ensureInboxIndexes, ensureOutboxIndexes } from '@canteenq/messaging';
import { outboxCollection, inboxCollection } from './collections.js';
import { InventoryModel } from '../models/inventory.model.js';
import { MenuItemModel } from '../models/menu-item.model.js';
import { OutletModel } from '../models/outlet.model.js';
import { ReservationModel } from '../models/reservation.model.js';

/** Explicit index creation, run once before the service accepts traffic (autoIndex is off). */
export async function ensureIndexes(): Promise<void> {
  await OutletModel.createIndexes();
  await MenuItemModel.createIndexes();
  await InventoryModel.createIndexes();
  await ReservationModel.createIndexes();
  await ensureOutboxIndexes(outboxCollection());
  await ensureInboxIndexes(inboxCollection());
}
