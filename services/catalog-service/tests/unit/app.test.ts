import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { importPrivateKey, importPublicKey, signAccessToken } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildApp } from '../../src/app.js';
import type { CatalogContext } from '../../src/config/context.js';

function send(app: Express, method: string, path: string): request.Test {
  switch (method) {
    case 'get':
      return request(app).get(path);
    case 'post':
      return request(app).post(path);
    case 'patch':
      return request(app).patch(path);
    case 'delete':
      return request(app).delete(path);
    default:
      throw new Error(`unsupported method ${method}`);
  }
}

const logger = createLogger({ service: 'test', level: 'silent' });
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();

async function ctx(): Promise<CatalogContext> {
  return {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'catalog-service',
      reservationExpiryIntervalMs: 2000,
      reservationExpiryBatchSize: 50,
      outboxRelayIntervalMs: 500,
    },
    keys: {
      accessPublic: await importPublicKey(pem(pair.publicKey, 'spki')),
      callerKeys: new Map(),
    },
  };
}

async function bearer(role: 'student' | 'staff' | 'admin' = 'admin') {
  const { token } = await signAccessToken(
    { privateKey: await importPrivateKey(pem(pair.privateKey, 'pkcs8')) },
    { sub: 'u1', role, tv: 0 },
  );
  return `Bearer ${token}`;
}

describe('catalog-service app (no database touched)', () => {
  it('/health/live is ok', async () => {
    const res = await request(buildApp({ logger, checks: [], ctx: await ctx() })).get(
      '/health/live',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'catalog-service' });
  });

  it('/health/ready is 503 when a dependency is down', async () => {
    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
      ctx: await ctx(),
    });
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });

  it('every mutating and read route rejects an unauthenticated request before touching the database', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const cases: [string, string][] = [
      ['get', '/api/v1/outlets'],
      ['get', '/api/v1/outlets/main-canteen'],
      ['post', '/api/v1/outlets'],
      ['patch', '/api/v1/outlets/main-canteen'],
      ['get', '/api/v1/outlets/main-canteen/menu'],
      ['post', '/api/v1/menu'],
      ['patch', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa'],
      ['delete', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa'],
      ['patch', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa/availability'],
      ['patch', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa/stock'],
    ];
    for (const [method, path] of cases) {
      const res = await send(app, method, path);
      expect(res.status, path).toBe(401);
    }
  });

  it('a student is forbidden from every admin-only mutation', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const auth = await bearer('student');
    for (const [method, path] of [
      ['post', '/api/v1/outlets'],
      ['patch', '/api/v1/outlets/main-canteen'],
      ['post', '/api/v1/menu'],
      ['patch', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa'],
      ['delete', '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa'],
    ] as const) {
      const res = await request(app)[method](path).set('Authorization', auth).send({});
      expect(res.status, path).toBe(403);
    }
  });

  it('a student is forbidden from staff-or-admin routes before any database lookup', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const auth = await bearer('student');
    for (const path of [
      '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa/availability',
      '/api/v1/menu/aaaaaaaaaaaaaaaaaaaaaaaa/stock',
    ]) {
      const res = await request(app)
        .patch(path)
        .set('Authorization', auth)
        .send({ isAvailable: true });
      expect(res.status, path).toBe(403);
    }
  });

  it('internal routes reject missing and unknown-caller service tokens', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    expect((await request(app).get('/internal/outlets/main-canteen')).status).toBe(401);
    expect(
      (await request(app).get('/internal/outlets/main-canteen').set('x-service-token', 'junk'))
        .status,
    ).toBe(403);
  });
});
