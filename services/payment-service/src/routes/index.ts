import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  type PublicKey,
} from '@canteenq/http-common';
import express, { Router } from 'express';
import { PaymentController } from '../controllers/payment.controller.js';
import type { PaymentService } from '../services/payment.service.js';

export interface PaymentRoutesDeps {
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
  return router;
}
