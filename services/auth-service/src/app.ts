import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import type { AuthContext } from './config/context.js';
import { SERVICE_NAME } from './config/logger.js';
import { createAuthModule } from './routes/index.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
  ctx: AuthContext;
}

/**
 * Auth service: identity, sessions and user administration. Internal service: browsers reach it
 * only through the gateway. `/internal/*` additionally requires a service token.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
    jsonLimit: '20kb',
  });
  const { publicRouter, internalRouter } = createAuthModule(deps.ctx);
  app.use(publicRouter);
  app.use(internalRouter);
  return finalizeApp(app);
}
