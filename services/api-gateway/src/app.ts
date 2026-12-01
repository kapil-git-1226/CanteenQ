import {
  createBaseApp,
  finalizeApp,
  probeDownstream,
  type DownstreamTarget,
  type Lifecycle,
} from '@canteenq/http-common';
import type { CheckResult } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';

export interface GatewayDeps {
  logger: Logger;
  lifecycle?: Lifecycle;
  corsOrigins: string[];
  downstreams: DownstreamTarget[];
  fetchImpl?: typeof fetch;
}

/**
 * Phase 0 gateway: health aggregation only. Auth, proxying and rate limiting arrive in Phase 1.
 * The gateway owns no domain database.
 */
export function buildApp(deps: GatewayDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    lifecycle: deps.lifecycle,
    corsOrigins: deps.corsOrigins,
  });

  app.get('/api/v1/health', async (_req, res) => {
    const requestId = res.getHeader('x-request-id') as string;
    const entries = await Promise.all(
      deps.downstreams.map(
        async (d) => [d.name, await probeDownstream(d, requestId, 2_000, deps.fetchImpl)] as const,
      ),
    );
    const checks: Record<string, CheckResult> = Object.fromEntries(entries);
    const down = Object.values(checks).some((c) => c.status === 'down');
    if (down) {
      res.status(503).json({
        success: false,
        error: {
          code: 'UNAVAILABLE',
          message: 'One or more services are unavailable',
          details: { checks },
        },
        requestId,
      });
      return;
    }
    res.json({ success: true, data: { status: 'ok', service: SERVICE_NAME, checks } });
  });

  return finalizeApp(app);
}
