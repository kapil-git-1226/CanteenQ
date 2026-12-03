import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import type { OrderContext } from './config/context.js';
import { SERVICE_NAME } from './config/logger.js';
import { createOrderModule } from './routes/index.js';
import type { OrderServices } from './services/container.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  ctx: OrderContext;
  /** Pre-built service graph, so the server's consumer and worker share the routes' wiring. */
  services?: OrderServices;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Order service: checkout, cancellation and order reads. Internal service: browsers reach it
 * only through the gateway.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  const { publicRouter, internalRouter } = createOrderModule(deps.ctx, deps.services);
  app.use(publicRouter);
  app.use(internalRouter);
  return finalizeApp(app);
}
