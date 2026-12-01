import { createHash, randomBytes } from 'node:crypto';

export interface GeneratedRefreshToken {
  raw: string;
  hash: string;
}

/** 256 bits of entropy, URL-safe. Only the hash is persisted. */
export function generateRefreshToken(): GeneratedRefreshToken {
  const raw = randomBytes(32).toString('base64url');
  return { raw, hash: hashRefreshToken(raw) };
}

export function hashRefreshToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/** Cheap shape check before touching the database. */
export function looksLikeRefreshToken(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

export type RefreshMiss = 'invalid' | 'expired' | 'revoked' | 'in_progress' | 'reuse';

export interface RefreshSessionView {
  consumedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
}

/**
 * Explain why an atomic "consume" matched nothing.
 *
 * - `in_progress`: token was rotated moments ago. Two tabs raced; the winner holds the new
 *   cookie. Answer 409 and let the loser retry. The family is NOT revoked.
 * - `reuse`: token was rotated earlier than the grace window. Treat as theft and revoke the family.
 */
export function classifyRefreshMiss(
  session: RefreshSessionView | null,
  now: Date,
  graceMs: number,
): RefreshMiss {
  if (!session) return 'invalid';
  if (session.revokedAt) return 'revoked';
  if (session.consumedAt) {
    return now.getTime() - session.consumedAt.getTime() <= graceMs ? 'in_progress' : 'reuse';
  }
  if (session.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'invalid';
}
