import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import type { SlotContext } from './config/context.js';
import { SERVICE_NAME } from './config/logger.js';
import { createSlotModule } from './routes/index.js';
import type { SlotServices } from './services/container.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  ctx: SlotContext;
  /** Pre-built service graph, so the server's consumers and workers share the HTTP routes' wiring. */
  services?: SlotServices;
  /** Reliability counters for `/health/metrics` (private network only). */
  metrics?: () => unknown;
}

/**
 * Slot service: pickup windows and their capacity. Internal service: browsers reach it only
 * through the gateway. `/internal/*` additionally requires a service token.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
  });
  const { publicRouter, internalRouter } = createSlotModule(deps.ctx, deps.logger, deps.services);
  app.use(publicRouter);
  app.use(internalRouter);
  return finalizeApp(app);
}
