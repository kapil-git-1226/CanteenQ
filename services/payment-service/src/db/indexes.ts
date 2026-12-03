import { ensureInboxIndexes, ensureOutboxIndexes } from '@canteenq/messaging';
import { AttemptModel } from '../models/attempt.model.js';
import { RefundModel } from '../models/refund.model.js';
import { WebhookModel } from '../models/webhook.model.js';
import { inboxCollection, outboxCollection } from './collections.js';

/** Explicit index creation, run once before the service accepts traffic (autoIndex is off). */
export async function ensureIndexes(): Promise<void> {
  await AttemptModel.createIndexes();
  await RefundModel.createIndexes();
  await WebhookModel.createIndexes();
  await ensureOutboxIndexes(outboxCollection());
  await ensureInboxIndexes(inboxCollection());
}
