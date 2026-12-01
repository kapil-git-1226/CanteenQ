import { AppError, getAuth } from '@canteenq/http-common';
import type { Request, RequestHandler } from 'express';
import type { AuthService } from '../services/auth.service.js';

/**
 * Cookie-authenticated endpoints must come from an allowed browser origin. Requests without an
 * Origin header (curl, server-to-server) are not browser CSRF vectors and pass.
 */
export function requireAllowedOrigin(allowed: string[]): RequestHandler {
  return (req: Request, _res, next) => {
    const origin = req.get('origin');
    if (origin !== undefined && !allowed.includes(origin)) {
      throw new AppError('FORBIDDEN', 'Origin not allowed', { reason: 'ORIGIN_NOT_ALLOWED' });
    }
    next();
  };
}

/** Loads the live user and rejects blocked or revoked tokens. Stores it on `res.locals`. */
export function requireCurrentUser(auth: AuthService): RequestHandler {
  return async (_req, res, next) => {
    res.locals['currentUser'] = await auth.requireCurrentUser(getAuth(res));
    next();
  };
}

/** Auth responses carry credentials or identity: never cacheable. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
};
