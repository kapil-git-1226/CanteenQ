import { ensureInboxIndexes } from '@canteenq/messaging';
import { SessionModel } from '../models/session.model.js';
import { UserModel } from '../models/user.model.js';
import { inboxCollection, noShowLogCollection } from './collections.js';

/**
 * Explicit index creation, run before the service accepts traffic (autoIndex is off). Idempotent.
 * In production the same call can run as a migration step before rollout.
 */
export async function ensureIndexes(): Promise<void> {
  await UserModel.createIndexes();
  await SessionModel.createIndexes();
  await ensureInboxIndexes(inboxCollection());
  await noShowLogCollection().createIndex({ orderId: 1 }, { unique: true, name: 'order_unique' });
}
