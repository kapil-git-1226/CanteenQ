import { describe, expect, it } from 'vitest';
import {
  classifyRefreshMiss,
  generateRefreshToken,
  hashRefreshToken,
  looksLikeRefreshToken,
} from '../../src/domain/refresh-token.js';

const now = new Date('2026-01-01T12:00:00Z');
const at = (offsetMs: number) => new Date(now.getTime() + offsetMs);
const GRACE = 10_000;

describe('refresh token generation', () => {
  it('produces 256-bit URL-safe tokens that are unique and hash deterministically', () => {
    const a = generateRefreshToken();
    const b = generateRefreshToken();
    expect(a.raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.raw).not.toBe(b.raw);
    expect(a.hash).toBe(hashRefreshToken(a.raw));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).not.toContain(a.raw);
  });

  it('shape check rejects non-strings, wrong lengths and bad characters', () => {
    expect(looksLikeRefreshToken(generateRefreshToken().raw)).toBe(true);
    for (const bad of [
      undefined,
      null,
      42,
      {},
      '',
      'short',
      'x'.repeat(44),
      `${'a'.repeat(42)}$`,
      ['a'.repeat(43)],
    ]) {
      expect(looksLikeRefreshToken(bad)).toBe(false);
    }
  });
});

describe('classifyRefreshMiss', () => {
  const live = { consumedAt: null, revokedAt: null, expiresAt: at(60_000) };

  it('unknown token is invalid', () => {
    expect(classifyRefreshMiss(null, now, GRACE)).toBe('invalid');
  });

  it('revoked takes precedence over everything else', () => {
    expect(
      classifyRefreshMiss({ ...live, revokedAt: at(-1000), consumedAt: at(-500) }, now, GRACE),
    ).toBe('revoked');
  });

  it('consumed within the grace window is a benign race', () => {
    expect(classifyRefreshMiss({ ...live, consumedAt: at(-2_000) }, now, GRACE)).toBe(
      'in_progress',
    );
    expect(classifyRefreshMiss({ ...live, consumedAt: at(-GRACE) }, now, GRACE)).toBe(
      'in_progress',
    );
  });

  it('consumed outside the grace window is reuse (theft signal)', () => {
    expect(classifyRefreshMiss({ ...live, consumedAt: at(-GRACE - 1) }, now, GRACE)).toBe('reuse');
    expect(classifyRefreshMiss({ ...live, consumedAt: at(-3_600_000) }, now, GRACE)).toBe('reuse');
  });

  it('with grace 0 any prior consumption is reuse', () => {
    expect(classifyRefreshMiss({ ...live, consumedAt: at(-1) }, now, 0)).toBe('reuse');
  });

  it('an unconsumed token past its expiry is expired', () => {
    expect(classifyRefreshMiss({ ...live, expiresAt: at(-1) }, now, GRACE)).toBe('expired');
    expect(classifyRefreshMiss({ ...live, expiresAt: now }, now, GRACE)).toBe('expired');
  });

  it('a live unconsumed token that missed the atomic update is treated as invalid', () => {
    expect(classifyRefreshMiss(live, now, GRACE)).toBe('invalid');
  });
});
