import { AppError, canAccessOutlet, getAuth } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import type { MenuService } from '../services/menu.service.js';

/**
 * Staff may mutate only menu items of their own outlet; admins may mutate any. The item's real
 * outlet comes from the database, never from the request, so a client cannot spoof ownership.
 */
export function requireMenuItemOutletAccess(menu: MenuService): RequestHandler {
  return async (req, res, next) => {
    const item = await menu.getOwned(req.params['id'] as string);
    if (!canAccessOutlet(getAuth(res), item.outletId)) {
      throw new AppError('FORBIDDEN', 'No access to this outlet');
    }
    next();
  };
}
