import type { Logger } from '@canteenq/logger';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { errorHandler, notFoundHandler } from './errors.js';
import { createHealthRouter, type ReadinessCheck } from './health.js';
import type { Lifecycle } from './lifecycle.js';
import { observeHttp } from './observability.js';
import { getRequestId, requestIdMiddleware } from './request-id.js';

export interface BaseAppOptions {
  service: string;
  logger: Logger;
  checks?: ReadinessCheck[];
  lifecycle?: Lifecycle;
  /** CORS allowlist. Omit for internal services that are never called by browsers. */
  corsOrigins?: string[];
  jsonLimit?: string;
  /**
   * Parse JSON bodies (default true). The gateway disables this: proxied bodies must reach the
   * owning service untouched (and webhooks need the raw bytes for signature checks).
   */
  parseJson?: boolean;
  /** Express `trust proxy` setting. Leave unset unless behind a known reverse proxy. */
  trustProxy?: boolean | number | string;
  /**
   * Reliability counters and gauges, served as JSON at `/health/metrics`. The gateway proxies only
   * routes listed in its table, so this is reachable on the private network, never from outside.
   */
  metrics?: () => unknown;
}

/**
 * Create an Express app with the shared baseline: request IDs, structured logging, Helmet,
 * body limits and health endpoints. Call `finalizeApp` after registering routes.
 */
export function createBaseApp(options: BaseAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy !== undefined) app.set('trust proxy', options.trustProxy);
  app.use(requestIdMiddleware);
  app.use(observeHttp(options));
  app.use(
    pinoHttp({
      logger: options.logger,
      genReqId: (req) => getRequestId(req),
      autoLogging: { ignore: (req) => req.url?.startsWith('/health/') ?? false },
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          url: req.url.split('?')[0],
        }),
      },
    }),
  );
  app.use(helmet());
  if (options.corsOrigins && options.corsOrigins.length > 0) {
    app.use(cors({ origin: options.corsOrigins, credentials: true }));
  }
  if (options.parseJson !== false) app.use(express.json({ limit: options.jsonLimit ?? '100kb' }));
  app.use(createHealthRouter(options.service, options.checks ?? [], options.lifecycle));
  const metrics = options.metrics;
  if (metrics) app.get('/health/metrics', (_req, res) => res.json(metrics()));
  return app;
}

/** Register the 404 and error envelope handlers. Must be last. */
export function finalizeApp(app: Express): Express {
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
