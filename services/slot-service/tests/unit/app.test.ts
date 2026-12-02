import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { importPrivateKey, importPublicKey, signAccessToken } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildApp } from '../../src/app.js';
import type { SlotContext } from '../../src/config/context.js';

function send(app: Express, method: string, path: string): request.Test {
  switch (method) {
    case 'get':
      return request(app).get(path);
    case 'post':
      return request(app).post(path);
    case 'put':
      return request(app).put(path);
    case 'patch':
      return request(app).patch(path);
    default:
      throw new Error(`unsupported method ${method}`);
  }
}

const logger = createLogger({ service: 'test', level: 'silent' });
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();

async function ctx(): Promise<SlotContext> {
  return {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'slot-service',
      reservationExpiryIntervalMs: 2000,
      reservationExpiryBatchSize: 50,
      outboxRelayIntervalMs: 500,
      slotGenerationIntervalMs: 900_000,
      slotGenerationDays: 2,
    },
    keys: {
      accessPublic: await importPublicKey(pem(pair.publicKey, 'spki')),
      callerKeys: new Map(),
    },
    outlets: { fetchOutlet: async () => null },
  };
}

async function bearer(role: 'student' | 'staff' | 'admin') {
  const { token } = await signAccessToken(
    { privateKey: await importPrivateKey(pem(pair.privateKey, 'pkcs8')) },
    { sub: 'u1', role, tv: 0 },
  );
  return `Bearer ${token}`;
}

const SLOT_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ROUTES: [string, string][] = [
  ['get', '/api/v1/outlets/main-canteen/slots'],
  ['get', '/api/v1/outlets/main-canteen/slot-config'],
  ['put', '/api/v1/outlets/main-canteen/slot-config'],
  ['post', '/api/v1/outlets/main-canteen/slots/generate'],
  ['patch', `/api/v1/slots/${SLOT_ID}`],
];
const ADMIN_ONLY = ROUTES.filter(([, p]) => !p.endsWith('/slots'));

describe('slot-service app (no database touched)', () => {
  it('/health/live is ok', async () => {
    const res = await request(buildApp({ logger, checks: [], ctx: await ctx() })).get(
      '/health/live',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'slot-service' });
  });

  it('/health/ready is 503 when a dependency is down', async () => {
    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
      ctx: await ctx(),
    });
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });

  it('every public route rejects an unauthenticated request before touching the database', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const [method, path] of ROUTES) {
      expect((await send(app, method, path)).status, path).toBe(401);
    }
  });

  it('students and staff are forbidden from every admin route', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const role of ['student', 'staff'] as const) {
      const auth = await bearer(role);
      for (const [method, path] of ADMIN_ONLY) {
        const res = await send(app, method, path).set('Authorization', auth).send({});
        expect(res.status, `${role} ${method} ${path}`).toBe(403);
      }
    }
  });

  it('internal routes reject missing and unknown-caller service tokens', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const path of [`/internal/slots/${SLOT_ID}`, '/internal/reservations/order-1']) {
      expect((await request(app).get(path)).status, path).toBe(401);
      expect((await request(app).get(path).set('x-service-token', 'junk')).status, path).toBe(403);
    }
  });
});
