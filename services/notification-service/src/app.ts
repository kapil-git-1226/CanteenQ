import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Health endpoints, request IDs and error envelopes. The sockets are attached to the same HTTP
 * server in `server.ts`; there are no REST domain routes. Browsers reach the sockets only through
 * the gateway's `/socket.io` route.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  return finalizeApp(app);
}
