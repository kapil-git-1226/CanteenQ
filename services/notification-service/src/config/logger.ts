import { createLogger } from '@canteenq/logger';
import type { Env } from './env.js';

export const SERVICE_NAME = 'notification-service';

export function buildLogger(env: Pick<Env, 'LOG_LEVEL'>) {
  return createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL });
}
