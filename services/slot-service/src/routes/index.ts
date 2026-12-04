import { SERVICE_SCOPES } from '@canteenq/contracts';
import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  requireServiceAuth,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { Router } from 'express';
import type { SlotContext } from '../config/context.js';
import { InternalController } from '../controllers/internal.controller.js';
import { SlotController } from '../controllers/slot.controller.js';
import { createSlotServices, type SlotServices } from '../services/container.js';

/** Wires the two route trees (public behind the gateway, internal behind service tokens). */
export function createSlotModule(
  ctx: SlotContext,
  logger: Logger,
  services: SlotServices = createSlotServices(ctx, logger),
) {
  const { config, keys } = ctx;
  const slots = new SlotController(services.schedule);
  const internal = new InternalController(
    services.slotRepo,
    services.configRepo,
    services.reservationRepo,
  );

  const verify = createAccessTokenVerifier({
    publicKey: keys.accessPublic,
    issuer: config.issuer,
    audience: config.audience,
  });
  const bearer = authenticate(verify);
  const admin = [bearer, requireRole('admin')];

  const publicRouter = Router();
  publicRouter.get('/api/v1/outlets/:id/slots', bearer, slots.list);
  publicRouter.get('/api/v1/outlets/:id/slot-config', ...admin, slots.getConfig);
  publicRouter.put('/api/v1/outlets/:id/slot-config', ...admin, slots.putConfig);
  publicRouter.post('/api/v1/outlets/:id/slots/generate', ...admin, slots.generate);
  publicRouter.patch('/api/v1/slots/:id', ...admin, slots.patch);

  const internalRouter = Router();
  const internalAuth = requireServiceAuth(SERVICE_SCOPES.slotRead, {
    callerKeys: keys.callerKeys,
    audience: config.serviceName,
  });
  internalRouter.get('/internal/slots/:id', internalAuth, internal.slot);
  internalRouter.get('/internal/reservations/:orderId', internalAuth, internal.reservation);
  const snapshotAuth = requireServiceAuth(SERVICE_SCOPES.snapshotRead, {
    callerKeys: keys.callerKeys,
    audience: config.serviceName,
  });
  internalRouter.get('/internal/snapshots/slots', snapshotAuth, internal.snapshots);

  return { publicRouter, internalRouter, services };
}
