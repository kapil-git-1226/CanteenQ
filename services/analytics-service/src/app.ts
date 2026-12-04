import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';
import { createAnalyticsRouter, type AnalyticsRoutesDeps } from './routes/index.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  /** Omitted in health-only tests. */
  routes?: AnalyticsRoutesDeps;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Analytics service: event projections and admin reports. It owns facts built from other
 * services' events and never reads their databases. Internal service: browsers reach it only
 * through the gateway.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  if (deps.routes) app.use(createAnalyticsRouter(deps.routes));
  return finalizeApp(app);
}
