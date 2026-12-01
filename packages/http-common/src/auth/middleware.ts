import type { Role, ServiceScope } from '@canteenq/contracts';
import type { Request, RequestHandler, Response } from 'express';
import { AppError } from '../errors.js';
import {
  AuthTokenError,
  type AccessTokenVerifier,
  type VerifiedAccessToken,
} from './access-token.js';
import {
  ServiceTokenError,
  verifyServiceToken,
  type ServiceTokenVerifierOptions,
} from './service-token.js';

export type AuthContext = VerifiedAccessToken;

const MAX_TOKEN_LENGTH = 4096;

/** Extract the bearer token. Returns undefined when absent, throws when malformed. */
export function readBearerToken(req: Pick<Request, 'headers'>): string | undefined {
  const header = req.headers.authorization;
  if (header === undefined) return undefined;
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
  if (!match?.[1] || match[1].length > MAX_TOKEN_LENGTH) {
    throw new AppError('UNAUTHENTICATED', 'Malformed Authorization header', {
      reason: 'MALFORMED_TOKEN',
    });
  }
  return match[1];
}

export function getAuth(res: Response): AuthContext {
  const auth = res.locals['auth'] as AuthContext | undefined;
  if (!auth)
    throw new AppError('UNAUTHENTICATED', 'Authentication required', { reason: 'MISSING_TOKEN' });
  return auth;
}

/** Validates the bearer JWT and stores the claims on `res.locals.auth`. Never trusts headers. */
export function authenticate(verify: AccessTokenVerifier): RequestHandler {
  return async (req, res, next) => {
    const token = readBearerToken(req);
    if (!token)
      throw new AppError('UNAUTHENTICATED', 'Authentication required', { reason: 'MISSING_TOKEN' });
    try {
      res.locals['auth'] = await verify(token);
    } catch (err) {
      const reason =
        err instanceof AuthTokenError && err.reason === 'expired'
          ? 'TOKEN_EXPIRED'
          : 'INVALID_TOKEN';
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired token', { reason });
    }
    next();
  };
}

export function requireRole(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    const auth = getAuth(res);
    if (!roles.includes(auth.role)) throw new AppError('FORBIDDEN', 'Insufficient role');
    next();
  };
}

/** Pure check reused by services: admins see every outlet, staff only their own, students none. */
export function canAccessOutlet(
  auth: Pick<AuthContext, 'role' | 'outletId'>,
  outletId: string,
): boolean {
  if (auth.role === 'admin') return true;
  return auth.role === 'staff' && auth.outletId !== undefined && auth.outletId === outletId;
}

export function requireOutletAccess(
  getOutletId: (req: Request) => string | undefined,
): RequestHandler {
  return (req, res, next) => {
    const outletId = getOutletId(req);
    if (!outletId || !canAccessOutlet(getAuth(res), outletId)) {
      throw new AppError('FORBIDDEN', 'No access to this outlet');
    }
    next();
  };
}

/** Guards `/internal/*` routes: a valid, scoped, short-lived token from an allowlisted caller. */
export function requireServiceAuth(
  scope: ServiceScope,
  options: ServiceTokenVerifierOptions,
): RequestHandler {
  return async (req, res, next) => {
    const header = req.headers['x-service-token'];
    if (typeof header !== 'string' || header.length === 0 || header.length > MAX_TOKEN_LENGTH) {
      throw new AppError('UNAUTHENTICATED', 'Service authentication required', {
        reason: 'MISSING_SERVICE_TOKEN',
      });
    }
    try {
      res.locals['caller'] = await verifyServiceToken(header, scope, options);
    } catch (err) {
      if (err instanceof ServiceTokenError) {
        throw new AppError('FORBIDDEN', 'Service token rejected', {
          reason: 'INVALID_SERVICE_TOKEN',
        });
      }
      throw err;
    }
    next();
  };
}
