import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '@canteenq/contracts';
import type { CookieOptions, Response } from 'express';
import type { AuthConfig } from '../config/context.js';
import type { IssuedRefresh } from '../services/session.service.js';

/**
 * httpOnly (no script access), SameSite=Lax (same-site deployment), path-scoped to the auth routes
 * so the refresh token is not sent with every API call. `Secure` is forced in production; the
 * non-secure variant exists for local HTTP development only.
 */
export function refreshCookieOptions(config: AuthConfig): CookieOptions {
  return {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
  };
}

export function setRefreshCookie(res: Response, refresh: IssuedRefresh, config: AuthConfig): void {
  res.cookie(REFRESH_COOKIE_NAME, refresh.raw, {
    ...refreshCookieOptions(config),
    expires: refresh.expiresAt,
  });
}

export function clearRefreshCookie(res: Response, config: AuthConfig): void {
  res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions(config));
}
