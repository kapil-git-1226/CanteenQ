import { SessionModel } from '../models/session.model.js';
import { UserModel } from '../models/user.model.js';

/**
 * Explicit index creation, run before the service accepts traffic (autoIndex is off). Idempotent.
 * In production the same call can run as a migration step before rollout.
 */
export async function ensureIndexes(): Promise<void> {
  await UserModel.createIndexes();
  await SessionModel.createIndexes();
}
