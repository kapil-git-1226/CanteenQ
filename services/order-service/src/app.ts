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
}

/**
 * Phase 0 skeleton: health endpoints, request IDs and error envelopes only. Domain routes are
 * registered here in later phases. Internal service: never called directly by browsers.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
  });
  return finalizeApp(app);
}
