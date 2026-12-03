import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';
import { createPaymentRouter, type PaymentRoutesDeps } from './routes/index.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  /** Omitted in health-only tests. */
  routes?: PaymentRoutesDeps;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Payment service: online payment attempts, the provider webhook and refunds. Internal service:
 * browsers reach it only through the gateway. The base app does not parse JSON, because the
 * webhook route must see the exact bytes the signature was computed over.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    parseJson: false,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  if (deps.routes) app.use(createPaymentRouter(deps.routes));
  return finalizeApp(app);
}
