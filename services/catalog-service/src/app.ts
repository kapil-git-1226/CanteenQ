import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import type { CatalogContext } from './config/context.js';
import { SERVICE_NAME } from './config/logger.js';
import { createCatalogModule } from './routes/index.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  ctx: CatalogContext;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Catalog service: outlets, menu and inventory. Internal service: browsers reach it only through
 * the gateway. `/internal/*` additionally requires a service token.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  const { publicRouter, internalRouter } = createCatalogModule(deps.ctx);
  app.use(publicRouter);
  app.use(internalRouter);
  return finalizeApp(app);
}
