import type { CheckResult } from '@canteenq/contracts';
import {
  AppError,
  authenticate,
  createBaseApp,
  finalizeApp,
  probeDownstream,
  type AccessTokenVerifier,
  type DownstreamTarget,
  type Lifecycle,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { Router, type Express, type RequestHandler } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { SERVICE_NAME } from './config/logger.js';
import { createLimiter, type LimiterConfig } from './middleware/rate-limit.js';
import { sanitizeHeaders } from './middleware/sanitize-headers.js';
import { createServiceProxy } from './proxy.js';
import { ROUTES, type ServiceKey } from './routes/table.js';
import { requireLiveAccount, type UserStatusChecker } from './services/user-status.js';

export interface GatewayDeps {
  logger: Logger;
  lifecycle?: Lifecycle;
  corsOrigins: string[];
  /** Health probe targets (all services; disabled ones have no URL). */
  downstreams: DownstreamTarget[];
  fetchImpl?: typeof fetch;
  /** Base URL per proxied service. A missing URL yields 503 SERVICE_NOT_ENABLED. */
  targets: Partial<Record<ServiceKey, string | undefined>>;
  verifyAccessToken: AccessTokenVerifier;
  userStatus: UserStatusChecker;
  rateLimits: {
    auth: LimiterConfig;
    general: LimiterConfig;
    /** Separate budgets (planning.md section 7). Default to the general limit when omitted. */
    checkout?: LimiterConfig;
    pickup?: LimiterConfig;
    webhook?: LimiterConfig;
  };
  proxyTimeoutMs?: number;
  trustProxy?: boolean | number | string;
}

/**
 * Edge: health aggregation, header sanitising, rate limiting, bearer validation and routing to the
 * owning service from an explicit allowlist. Owns no domain database.
 */
export function buildApp(deps: GatewayDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    lifecycle: deps.lifecycle,
    corsOrigins: deps.corsOrigins,
    parseJson: false,
    trustProxy: deps.trustProxy,
  });

  app.get('/api/v1/health', async (_req, res) => {
    const requestId = res.getHeader('x-request-id') as string;
    const entries = await Promise.all(
      deps.downstreams.map(
        async (d) => [d.name, await probeDownstream(d, requestId, 2_000, deps.fetchImpl)] as const,
      ),
    );
    const checks: Record<string, CheckResult> = Object.fromEntries(entries);
    if (Object.values(checks).some((c) => c.status === 'down')) {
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

  const limiters = {
    auth: createLimiter('auth', deps.rateLimits.auth),
    general: createLimiter('general', deps.rateLimits.general),
    checkout: createLimiter('checkout', deps.rateLimits.checkout ?? deps.rateLimits.general),
    pickup: createLimiter('pickup', deps.rateLimits.pickup ?? deps.rateLimits.general),
    webhook: createLimiter('webhook', deps.rateLimits.webhook ?? deps.rateLimits.general),
  };
  const bearer = authenticate(deps.verifyAccessToken);
  const liveAccount = requireLiveAccount(deps.userStatus);
  const timeoutMs = deps.proxyTimeoutMs ?? 5_000;
  const proxies = new Map<string, RequestHandler>();

  const proxyFor = (service: ServiceKey): RequestHandler => {
    const target = deps.targets[service];
    if (!target) {
      return () => {
        throw new AppError('UNAVAILABLE', 'Service not enabled', { reason: 'SERVICE_NOT_ENABLED' });
      };
    }
    let p = proxies.get(service);
    if (!p) {
      p = createServiceProxy({ target, timeoutMs });
      proxies.set(service, p);
    }
    return p;
  };

  const api = Router();
  api.use(sanitizeHeaders);
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  for (const route of ROUTES) {
    const chain: RequestHandler[] = [limiters[route.limiter]];
    if (route.auth === 'bearer') chain.push(bearer, liveAccount);
    chain.push(proxyFor(route.service));
    api[route.method](route.path, ...chain);
  }
  app.use(api);

  // Realtime: the Socket.io handshake carries the access token and the notification service
  // verifies it, so the gateway only rate-limits and passes the connection through. The upgrade
  // handler is exposed for `server.ts` to attach to the HTTP server.
  const notification = deps.targets.notification;
  if (notification) {
    const wsProxy = createProxyMiddleware({
      target: notification,
      ws: true,
      changeOrigin: false,
      pathFilter: '/socket.io',
    });
    app.use('/socket.io', limiters.general);
    app.use(wsProxy);
    app.set('wsUpgrade', wsProxy.upgrade);
  }

  return finalizeApp(app);
}
