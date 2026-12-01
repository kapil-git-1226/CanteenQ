import { randomUUID } from 'node:crypto';
import { AppError } from '@canteenq/http-common';
import mongoose, { type ClientSession, type Types } from 'mongoose';
import type { AuthConfig } from '../config/context.js';
import {
  classifyRefreshMiss,
  generateRefreshToken,
  hashRefreshToken,
  looksLikeRefreshToken,
} from '../domain/refresh-token.js';
import type { UserRecord } from '../models/user.model.js';
import type { SessionRepository } from '../repositories/session.repository.js';
import type { UserRepository } from '../repositories/user.repository.js';

const DAY_MS = 86_400_000;
/** Consumed/expired records stay this long so late reuse of an old token is still detected. */
const RETENTION_DAYS = 30;

export interface IssuedRefresh {
  raw: string;
  familyId: string;
  expiresAt: Date;
}

export interface RotationResult extends IssuedRefresh {
  user: UserRecord;
}

export async function inTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export class SessionService {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly users: UserRepository,
    private readonly config: AuthConfig,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Start a new session family at login. */
  async start(userId: Types.ObjectId, userAgent: string | undefined): Promise<IssuedRefresh> {
    return this.insertToken(userId, randomUUID(), userAgent);
  }

  private async insertToken(
    userId: Types.ObjectId,
    familyId: string,
    userAgent: string | undefined,
    session?: ClientSession,
  ): Promise<IssuedRefresh> {
    const now = this.clock();
    const token = generateRefreshToken();
    const expiresAt = new Date(now.getTime() + this.config.refreshTtlDays * DAY_MS);
    await this.sessions.insert(
      {
        userId,
        familyId,
        tokenHash: token.hash,
        expiresAt,
        purgeAt: new Date(expiresAt.getTime() + RETENTION_DAYS * DAY_MS),
        userAgent,
      },
      session,
    );
    return { raw: token.raw, familyId, expiresAt };
  }

  /**
   * Rotate a refresh token: consume the presented one and issue its successor in one transaction.
   *
   * Concurrency policy (documented in ADR 0006):
   *  - Two requests race with the same token: one wins the atomic consume. The loser is retried by
   *    the transaction machinery, finds the token consumed moments ago and gets 409
   *    REFRESH_IN_PROGRESS. The family stays valid and the client retries with the cookie the
   *    winner just received.
   *  - A token consumed longer ago than the grace window is reuse: the whole family is revoked.
   */
  async rotate(rawToken: unknown, userAgent: string | undefined): Promise<RotationResult> {
    if (!looksLikeRefreshToken(rawToken)) {
      throw new AppError('UNAUTHENTICATED', 'Invalid refresh token', {
        reason: 'INVALID_REFRESH_TOKEN',
      });
    }
    const tokenHash = hashRefreshToken(rawToken);
    const now = this.clock();

    type Outcome =
      | { kind: 'miss' }
      | { kind: 'ok'; userId: Types.ObjectId; familyId: string; next: IssuedRefresh };
    const outcome = await inTransaction<Outcome>(async (session) => {
      const consumed = await this.sessions.consume(tokenHash, now, session);
      if (!consumed) return { kind: 'miss' };
      const next = await this.insertToken(consumed.userId, consumed.familyId, userAgent, session);
      return { kind: 'ok', userId: consumed.userId, familyId: consumed.familyId, next };
    });

    if (outcome.kind === 'miss') await this.rejectMiss(tokenHash, now);
    if (outcome.kind !== 'ok') throw new AppError('UNAUTHENTICATED', 'Invalid refresh token');

    const user = await this.users.findById(outcome.userId.toString());
    if (!user || user.isBlocked) {
      await this.sessions.revokeFamily(outcome.familyId, this.clock());
      throw new AppError(
        user ? 'FORBIDDEN' : 'UNAUTHENTICATED',
        user ? 'Account is blocked' : 'Invalid refresh token',
        { reason: user ? 'ACCOUNT_BLOCKED' : 'INVALID_REFRESH_TOKEN' },
      );
    }
    return { ...outcome.next, user };
  }

  private async rejectMiss(tokenHash: string, now: Date): Promise<never> {
    const record = await this.sessions.findByHash(tokenHash);
    const miss = classifyRefreshMiss(record, now, this.config.refreshReuseGraceSeconds * 1000);
    switch (miss) {
      case 'in_progress':
        throw new AppError('CONFLICT', 'Refresh already in progress, retry with the new cookie', {
          reason: 'REFRESH_IN_PROGRESS',
        });
      case 'reuse':
        if (record) await this.sessions.revokeFamily(record.familyId, now);
        throw new AppError('UNAUTHENTICATED', 'Refresh token reuse detected, session revoked', {
          reason: 'TOKEN_REUSED',
        });
      case 'revoked':
        throw new AppError('UNAUTHENTICATED', 'Session revoked', { reason: 'SESSION_REVOKED' });
      case 'expired':
        throw new AppError('UNAUTHENTICATED', 'Refresh token expired', {
          reason: 'REFRESH_EXPIRED',
        });
      default:
        throw new AppError('UNAUTHENTICATED', 'Invalid refresh token', {
          reason: 'INVALID_REFRESH_TOKEN',
        });
    }
  }

  /** Logout: revoke the whole family of the presented token. Unknown tokens are ignored. */
  async revokeByToken(rawToken: unknown): Promise<void> {
    if (!looksLikeRefreshToken(rawToken)) return;
    const record = await this.sessions.findByHash(hashRefreshToken(rawToken));
    if (record) await this.sessions.revokeFamily(record.familyId, this.clock());
  }
}
