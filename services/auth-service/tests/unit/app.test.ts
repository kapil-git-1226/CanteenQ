import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { SERVICE_SCOPES } from '@canteenq/contracts';
import {
  importPrivateKey,
  importPublicKey,
  signServiceToken,
  type PublicKey,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthConfig, AuthContext } from '../../src/config/context.js';
import { refreshCookieOptions } from '../../src/controllers/cookies.js';
import { toUserDto, toUserStatus } from '../../src/domain/user-dto.js';
import type { UserRecord } from '../../src/models/user.model.js';
import { PasswordService } from '../../src/services/password.service.js';

const logger = createLogger({ service: 'test', level: 'silent' });
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const config: AuthConfig = {
  issuer: 'canteenq-auth',
  audience: 'canteenq-api',
  accessTtlSeconds: 900,
  refreshTtlDays: 7,
  refreshReuseGraceSeconds: 10,
  bcryptCost: 4,
  cookieSecure: false,
  allowedEmailDomain: undefined,
  clientOrigins: ['http://localhost:5173'],
  serviceName: 'auth-service',
};

async function ctx(): Promise<AuthContext> {
  return {
    config,
    keys: {
      accessPrivate: await importPrivateKey(pem(access.privateKey, 'pkcs8')),
      accessPublic: await importPublicKey(pem(access.publicKey, 'spki')),
      callerKeys: new Map<string, PublicKey>(),
    },
  };
}

describe('auth-service app (no database touched)', () => {
  it('/health/live is ok', async () => {
    const res = await request(buildApp({ logger, checks: [], ctx: await ctx() })).get(
      '/health/live',
    );
    expect(res.body).toEqual({ status: 'ok', service: 'auth-service' });
  });

  it('/health/ready is 503 when a dependency is down', async () => {
    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
      ctx: await ctx(),
    });
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });

  it('protected routes reject unauthenticated requests before any database access', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const [method, path] of [
      ['get', '/api/v1/auth/me'],
      ['get', '/api/v1/admin/users'],
      ['post', '/api/v1/admin/staff'],
      ['patch', '/api/v1/admin/users/aaaaaaaaaaaaaaaaaaaaaaaa/block'],
    ] as const) {
      const res = await request(app)[method](path);
      expect(res.status, path).toBe(401);
    }
  });

  it('request bodies are validated before any database access', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'x', email: 'bad', password: 'p', role: 'admin' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('internal routes reject missing and forged service tokens', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    expect((await request(app).get(`/internal/users/${id}/status`)).status).toBe(401);
    expect(
      (await request(app).get(`/internal/users/${id}/status`).set('x-service-token', 'junk'))
        .status,
    ).toBe(403);
    const rogue = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const forged = await signServiceToken(
      { issuer: 'api-gateway', privateKey: await importPrivateKey(pem(rogue.privateKey, 'pkcs8')) },
      'auth-service',
      SERVICE_SCOPES.authUserStatus,
    );
    expect(
      (await request(app).get(`/internal/users/${id}/status`).set('x-service-token', forged))
        .status,
    ).toBe(403);
  });
});

describe('refresh cookie options', () => {
  it('is httpOnly, SameSite=Lax and scoped to the auth path', () => {
    expect(refreshCookieOptions(config)).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/api/v1/auth',
    });
  });

  it('is Secure when configured (production)', () => {
    expect(refreshCookieOptions({ ...config, cookieSecure: true }).secure).toBe(true);
  });
});

describe('PasswordService', () => {
  it('hashes with bcrypt at the configured cost and verifies', async () => {
    const svc = new PasswordService(12);
    const pw = `Pw${randomBytes(8).toString('hex')}1`;
    const hash = await svc.hash(pw);
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(hash).not.toContain(pw);
    expect(await svc.verify(pw, hash)).toBe(true);
    expect(await svc.verify(`${pw}x`, hash)).toBe(false);
  });

  it('rejects over-long passwords instead of truncating', async () => {
    const svc = new PasswordService(4);
    const hash = await svc.hash('a1' + 'x'.repeat(70));
    expect(await svc.verify('a1' + 'x'.repeat(70) + 'EXTRA', hash)).toBe(false);
  });

  it('dummy verification always returns false', async () => {
    expect(await new PasswordService(4).verifyAgainstDummy('whatever1')).toBe(false);
  });
});

describe('user projections', () => {
  const user = {
    _id: { toString: () => 'abc' },
    name: 'N',
    email: 'n@x.co',
    passwordHash: '$2b$12$secret',
    role: 'staff',
    outletId: 'main-canteen',
    isBlocked: false,
    noShowCount: 1,
    tokenVersion: 5,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date(),
  } as unknown as UserRecord;

  it('the public DTO never exposes the hash or token version', () => {
    const dto = toUserDto(user);
    expect(JSON.stringify(dto)).not.toMatch(/secret|passwordHash|tokenVersion/);
    expect(dto).toMatchObject({ id: 'abc', role: 'staff', outletId: 'main-canteen', rollNo: null });
  });

  it('the internal status exposes the token version', () => {
    expect(toUserStatus(user)).toEqual({
      userId: 'abc',
      role: 'staff',
      outletId: 'main-canteen',
      isBlocked: false,
      tokenVersion: 5,
    });
  });
});
