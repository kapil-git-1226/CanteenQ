import { analyticsQuerySchema } from '@canteenq/contracts';
import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  type PublicKey,
} from '@canteenq/http-common';
import { Router, type RequestHandler } from 'express';
import type { AnalyticsService } from '../services/analytics.service.js';

export interface AnalyticsRoutesDeps {
  analytics: AnalyticsService;
  accessPublicKey: PublicKey;
  issuer: string;
  audience: string;
}

/**
 * Admin-only reads (planning section 7). The filters are parsed with a strict allowlist: nothing
 * from the query string is passed into a database filter as-is.
 */
export function createAnalyticsRouter(deps: AnalyticsRoutesDeps): Router {
  const bearer = authenticate(
    createAccessTokenVerifier({
      publicKey: deps.accessPublicKey,
      issuer: deps.issuer,
      audience: deps.audience,
    }),
  );
  const admin = [bearer, requireRole('admin')];
  const read =
    (fn: (q: ReturnType<typeof analyticsQuerySchema.parse>) => Promise<unknown>): RequestHandler =>
    async (req, res) => {
      const data = await fn(analyticsQuerySchema.parse(req.query));
      res.json({ success: true, data });
    };

  const router = Router();
  const a = deps.analytics;
  router.get(
    '/api/v1/admin/analytics/overview',
    ...admin,
    read((q) => a.overview(q)),
  );
  router.get(
    '/api/v1/admin/analytics/peak-hours',
    ...admin,
    read((q) => a.peakHours(q)),
  );
  router.get(
    '/api/v1/admin/analytics/top-items',
    ...admin,
    read((q) => a.topItems(q)),
  );
  router.get(
    '/api/v1/admin/analytics/wait-times',
    ...admin,
    read((q) => a.waitTimes(q)),
  );
  router.get(
    '/api/v1/admin/analytics/no-shows',
    ...admin,
    read((q) => a.noShows(q)),
  );
  router.get('/api/v1/admin/analytics/status', ...admin, async (_req, res) => {
    res.json({ success: true, data: await a.status() });
  });
  return router;
}
