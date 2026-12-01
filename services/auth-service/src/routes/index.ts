import { SERVICE_SCOPES } from '@canteenq/contracts';
import {
  authenticate,
  createAccessTokenVerifier,
  requireRole,
  requireServiceAuth,
} from '@canteenq/http-common';
import cookieParser from 'cookie-parser';
import { Router } from 'express';
import type { AuthContext } from '../config/context.js';
import { AdminController } from '../controllers/admin.controller.js';
import { AuthController } from '../controllers/auth.controller.js';
import { InternalController } from '../controllers/internal.controller.js';
import { noStore, requireAllowedOrigin, requireCurrentUser } from '../middleware/guards.js';
import { SessionRepository } from '../repositories/session.repository.js';
import { UserRepository } from '../repositories/user.repository.js';
import { AuthService } from '../services/auth.service.js';
import { PasswordService } from '../services/password.service.js';
import { SessionService } from '../services/session.service.js';
import { TokenService } from '../services/token.service.js';
import { UserAdminService } from '../services/user-admin.service.js';

/** Composition root for the auth module. Returns the public router and the internal router. */
export function createAuthModule(ctx: AuthContext) {
  const { config, keys } = ctx;
  const userRepo = new UserRepository();
  const sessionRepo = new SessionRepository();
  const passwords = new PasswordService(config.bcryptCost);
  const sessions = new SessionService(sessionRepo, userRepo, config);
  const authService = new AuthService(config, userRepo, passwords, new TokenService(ctx), sessions);
  const adminService = new UserAdminService(userRepo, sessionRepo, passwords);

  const verify = createAccessTokenVerifier({
    publicKey: keys.accessPublic,
    issuer: config.issuer,
    audience: config.audience,
  });
  const bearer = authenticate(verify);
  const currentUser = requireCurrentUser(authService);
  const cookieRoute = [cookieParser(), requireAllowedOrigin(config.clientOrigins)];

  const auth = new AuthController(authService, config);
  const admin = new AdminController(adminService);
  const internal = new InternalController(userRepo);

  const publicRouter = Router();
  publicRouter.use(noStore);

  publicRouter.post('/api/v1/auth/register', auth.register);
  publicRouter.post('/api/v1/auth/login', auth.login);
  publicRouter.post('/api/v1/auth/refresh', ...cookieRoute, auth.refresh);
  publicRouter.post('/api/v1/auth/logout', ...cookieRoute, auth.logout);
  publicRouter.get('/api/v1/auth/me', bearer, currentUser, auth.me);

  // Admin routes re-check current status in the database on every call, including reads.
  const adminOnly = [bearer, requireRole('admin'), currentUser];
  publicRouter.get('/api/v1/admin/users', ...adminOnly, admin.list);
  publicRouter.post('/api/v1/admin/staff', ...adminOnly, admin.createStaff);
  publicRouter.patch('/api/v1/admin/users/:id/block', ...adminOnly, admin.block);

  const internalRouter = Router();
  internalRouter.use(noStore);
  internalRouter.get(
    '/internal/users/:id/status',
    requireServiceAuth(SERVICE_SCOPES.authUserStatus, {
      callerKeys: keys.callerKeys,
      audience: config.serviceName,
    }),
    internal.userStatus,
  );

  return {
    publicRouter,
    internalRouter,
    services: { authService, adminService, passwords, userRepo, sessionRepo },
  };
}
