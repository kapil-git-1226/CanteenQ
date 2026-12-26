import {
  HEADER_REQUEST_ID,
  SERVICE_SCOPES,
  userStatusSchema,
  type UserStatus,
} from '@canteenq/contracts';
import {
  AppError,
  getAuth,
  outgoingTraceHeaders,
  signServiceToken,
  type PrivateKey,
} from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { AccountBreaker } from './account-breaker.js';

export interface UserStatusChecker {
  /** Returns null when the account no longer exists. Throws when the lookup cannot be completed. */
  check(userId: string, requestId: string): Promise<UserStatus | null>;
}

export interface UserStatusClientOptions {
  authUrl: string | undefined;
  privateKey: PrivateKey;
  issuer: string;
  audience: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Bounded internal lookup against the auth service, authenticated with a short-lived service JWT. */
export class UserStatusClient implements UserStatusChecker {
  private readonly breaker = new AccountBreaker();

  constructor(private readonly o: UserStatusClientOptions) {}

  async check(userId: string, requestId: string): Promise<UserStatus | null> {
    return this.breaker.run(() => this.lookup(userId, requestId));
  }

  private async lookup(userId: string, requestId: string): Promise<UserStatus | null> {
    if (!this.o.authUrl) throw new Error('auth service not enabled');
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      this.o.audience,
      SERVICE_SCOPES.authUserStatus,
    );
    const url = new URL(`/internal/users/${encodeURIComponent(userId)}/status`, this.o.authUrl);
    const headers = {
      'x-service-token': token,
      [HEADER_REQUEST_ID]: requestId,
      ...outgoingTraceHeaders(),
    };
    const timeoutMs = this.o.timeoutMs ?? 2000;
    const overall = AbortSignal.timeout(timeoutMs);
    const request = (signal: AbortSignal) => (this.o.fetchImpl ?? fetch)(url, { headers, signal });
    const first = await request(
      AbortSignal.any([overall, AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs / 2)))]),
    ).catch((error: unknown) => {
      if (overall.aborted) throw error;
      return null;
    });
    // The only retried operation is this read. Both attempts share the original time budget.
    if (first && first.status >= 500) await first.body?.cancel();
    const res = first && first.status < 500 ? first : await request(overall);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`user status lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: unknown };
    return userStatusSchema.parse(body.data);
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Sensitive (mutating) requests must come from an account that is currently valid. The access token
 * is stateless, so a blocked or role-changed user could otherwise keep mutating for up to 15
 * minutes. Fails closed: if the lookup cannot be completed the request is refused with 503.
 * Reads accept the documented short staleness.
 */
export function requireLiveAccount(checker: UserStatusChecker): RequestHandler {
  return async (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const auth = getAuth(res);
    const requestId = String(res.getHeader('x-request-id') ?? 'unknown');
    let status: UserStatus | null;
    try {
      status = await checker.check(auth.sub, requestId);
    } catch {
      throw new AppError('UNAVAILABLE', 'Unable to verify account status, try again', {
        reason: 'ACCOUNT_STATUS_UNAVAILABLE',
      });
    }
    if (!status)
      throw new AppError('UNAUTHENTICATED', 'Account not found', { reason: 'TOKEN_REVOKED' });
    if (status.isBlocked)
      throw new AppError('FORBIDDEN', 'Account is blocked', { reason: 'ACCOUNT_BLOCKED' });
    if (status.tokenVersion !== auth.tv || status.role !== auth.role) {
      throw new AppError('UNAUTHENTICATED', 'Token has been revoked', { reason: 'TOKEN_REVOKED' });
    }
    next();
  };
}
