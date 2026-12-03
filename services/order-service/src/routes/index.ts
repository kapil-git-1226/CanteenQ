import { authenticate, createAccessTokenVerifier, requireRole } from '@canteenq/http-common';
import { Router } from 'express';
import type { OrderContext } from '../config/context.js';
import { KitchenController } from '../controllers/kitchen.controller.js';
import { OrderController } from '../controllers/order.controller.js';
import { createOrderServices, type OrderServices } from '../services/container.js';

/** Public routes behind the gateway. There are no internal routes in this phase. */
export function createOrderModule(
  ctx: OrderContext,
  services: OrderServices = createOrderServices(ctx),
) {
  const { config, keys } = ctx;
  const controller = new OrderController(services, config.pickupCodeSecret);
  const verify = createAccessTokenVerifier({
    publicKey: keys.accessPublic,
    issuer: config.issuer,
    audience: config.audience,
  });
  const bearer = authenticate(verify);
  const student = [bearer, requireRole('student')];

  const kitchen = new KitchenController(services, config.pickupCodeSecret);
  const staffOnly = [bearer, requireRole('staff', 'admin')];

  const publicRouter = Router();
  // Kitchen and pickup (Phase 6). Scope (outlet) is checked by KitchenService, not only the role.
  publicRouter.get('/api/v1/staff/orders', ...staffOnly, kitchen.list);
  publicRouter.post('/api/v1/staff/orders/verify-pickup', ...staffOnly, kitchen.verify);
  publicRouter.post('/api/v1/staff/orders/:id/pickup', ...staffOnly, kitchen.pickup);
  publicRouter.post(
    '/api/v1/staff/orders/:id/counter-payment',
    ...staffOnly,
    kitchen.counterPayment,
  );
  publicRouter.patch('/api/v1/orders/:id/status', ...staffOnly, kitchen.changeStatus);
  publicRouter.post('/api/v1/orders/:id/check-in', bearer, kitchen.checkIn);
  // Public screen data: token numbers only, no authentication, nothing personal.
  publicRouter.get('/api/v1/display/outlets/:outletId/tokens', kitchen.display);

  publicRouter.post('/api/v1/orders', ...student, controller.create);
  // Registered before `/:id`, so "mine" is never read as an order id.
  publicRouter.get('/api/v1/orders/mine', ...student, controller.mine);
  publicRouter.get('/api/v1/orders/:id', bearer, controller.get);
  publicRouter.post('/api/v1/orders/:id/cancel', ...student, controller.cancel);

  return { publicRouter, services };
}
