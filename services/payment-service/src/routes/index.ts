import { SERVICE_SCOPES } from '@canteenq/contracts';
import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  requireServiceAuth,
  type PublicKey,
} from '@canteenq/http-common';
import express, { Router } from 'express';
import { PaymentController } from '../controllers/payment.controller.js';
import type { PaymentService } from '../services/payment.service.js';

export interface PaymentRoutesDeps {
  /** Public keys of services allowed to call `/internal/*`, keyed by service name. */
  callerKeys?: ReadonlyMap<string, PublicKey>;
  payments: PaymentService;
  webhookSecret: string;
  accessPublicKey: PublicKey;
  issuer: string;
  audience: string;
}

/** Public routes behind the gateway. JSON parsing is per route: the webhook needs raw bytes. */
export function createPaymentRouter(deps: PaymentRoutesDeps): Router {
  const controller = new PaymentController(deps.payments, deps.webhookSecret);
  const bearer = authenticate(
    createAccessTokenVerifier({
      publicKey: deps.accessPublicKey,
      issuer: deps.issuer,
      audience: deps.audience,
    }),
  );
  const router = Router();

  router.post(
    '/api/v1/payments/webhook',
    express.raw({ type: '*/*', limit: '64kb' }),
    controller.webhook,
  );
  router.get('/api/v1/payments/orders/:orderId', bearer, controller.view);
  router.post(
    '/api/v1/payments/orders/:orderId/retry',
    bearer,
    requireRole('student'),
    controller.retry,
  );
  // Internal: only services holding a scoped token, never routed by the gateway.
  router.get(
    '/internal/snapshots/payments',
    requireServiceAuth(SERVICE_SCOPES.snapshotRead, {
      callerKeys: deps.callerKeys ?? new Map(),
      audience: 'payment-service',
    }),
    controller.snapshots,
  );
  return router;
}
