import { SERVICE_SCOPES } from '@canteenq/contracts';
import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  requireServiceAuth,
} from '@canteenq/http-common';
import { Router } from 'express';
import type { CatalogContext } from '../config/context.js';
import { InternalController } from '../controllers/internal.controller.js';
import { MenuController } from '../controllers/menu.controller.js';
import { OutletController } from '../controllers/outlet.controller.js';
import { outboxCollection } from '../db/collections.js';
import { requireMenuItemOutletAccess } from '../middleware/guards.js';
import { InventoryRepository } from '../repositories/inventory.repository.js';
import { MenuItemRepository } from '../repositories/menu-item.repository.js';
import { OutletRepository } from '../repositories/outlet.repository.js';
import { ReservationRepository } from '../repositories/reservation.repository.js';
import { CatalogEventsService } from '../services/events.service.js';
import { InventoryService } from '../services/inventory.service.js';
import { MenuService } from '../services/menu.service.js';
import { OutletService } from '../services/outlet.service.js';

/** Composition root: wires repositories, services, controllers and the two route trees. */
export function createCatalogModule(ctx: CatalogContext) {
  const { config, keys } = ctx;
  const outletRepo = new OutletRepository();
  const menuItemRepo = new MenuItemRepository();
  const inventoryRepo = new InventoryRepository();
  const reservationRepo = new ReservationRepository();
  const events = new CatalogEventsService(outboxCollection());

  const outletService = new OutletService(outletRepo, events);
  const menuService = new MenuService(outletRepo, menuItemRepo, inventoryRepo, events);
  const inventoryService = new InventoryService(
    outletRepo,
    menuItemRepo,
    inventoryRepo,
    reservationRepo,
  );

  const outlets = new OutletController(outletService);
  const menu = new MenuController(menuService, outletService);
  const internal = new InternalController(outletRepo, reservationRepo);

  const verify = createAccessTokenVerifier({
    publicKey: keys.accessPublic,
    issuer: config.issuer,
    audience: config.audience,
  });
  const bearer = authenticate(verify);
  const admin = [bearer, requireRole('admin')];
  const staffOwnOutlet = [
    bearer,
    requireRole('staff', 'admin'),
    requireMenuItemOutletAccess(menuService),
  ];

  const publicRouter = Router();

  publicRouter.get('/api/v1/public/menu', menu.preview);
  publicRouter.get('/api/v1/outlets', bearer, outlets.list);
  publicRouter.get('/api/v1/outlets/:id', bearer, outlets.get);
  publicRouter.post('/api/v1/outlets', ...admin, outlets.create);
  publicRouter.patch('/api/v1/outlets/:id', ...admin, outlets.update);

  publicRouter.get('/api/v1/outlets/:id/menu', bearer, menu.list);
  publicRouter.post('/api/v1/menu', ...admin, menu.create);
  publicRouter.patch('/api/v1/menu/:id', ...admin, menu.update);
  publicRouter.delete('/api/v1/menu/:id', ...admin, menu.remove);
  publicRouter.patch('/api/v1/menu/:id/availability', ...staffOwnOutlet, menu.setAvailability);
  publicRouter.patch('/api/v1/menu/:id/stock', ...staffOwnOutlet, menu.setStock);

  const internalRouter = Router();
  const internalAuth = requireServiceAuth(SERVICE_SCOPES.catalogRead, {
    callerKeys: keys.callerKeys,
    audience: config.serviceName,
  });
  internalRouter.get('/internal/outlets/:id', internalAuth, internal.outlet);
  internalRouter.get('/internal/reservations/:orderId', internalAuth, internal.reservation);

  return {
    publicRouter,
    internalRouter,
    services: {
      outletRepo,
      menuItemRepo,
      inventoryRepo,
      reservationRepo,
      events,
      inventoryService,
    },
  };
}
