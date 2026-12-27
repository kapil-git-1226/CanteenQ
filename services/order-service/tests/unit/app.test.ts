import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { importPrivateKey, importPublicKey, signAccessToken } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import type { Express } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { OrderContext } from '../../src/config/context.js';

const logger = createLogger({ service: 'test', level: 'silent' });
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();

async function ctx(): Promise<OrderContext> {
  return {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'order-service',
      pickupCodeSecret: 'x'.repeat(40),
      outboxRelayIntervalMs: 500,
      checkoutDeadlineMs: 600_000,
      checkoutMinRemainingMs: 60_000,
      sagaStepTimeoutMs: 15_000,
      sagaMaxAttempts: 8,
      sagaPollIntervalMs: 1_000,
      sagaBatchSize: 20,
      outboxMaxPending: 2_000,
      outboxMaxAgeMs: 120_000,
      sagaStaleMs: 900_000,
      sagaWatchdogIntervalMs: 30_000,
      noShowGraceMs: 900_000,
      noShowIntervalMs: 30_000,
    },
    keys: { accessPublic: await importPublicKey(pem(pair.publicKey, 'spki')) },
    slots: { getSlot: async () => null },
  };
}

async function bearer(role: 'student' | 'staff' | 'admin') {
  const { token } = await signAccessToken(
    { privateKey: await importPrivateKey(pem(pair.privateKey, 'pkcs8')) },
    { sub: 'u1', role, tv: 0 },
  );
  return `Bearer ${token}`;
}

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const KEY = '3f1c6a0e-8d2b-4f8e-9a55-2a2b7c1d9e10';

function send(app: Express, method: 'get' | 'post', path: string): request.Test {
  return method === 'get' ? request(app).get(path) : request(app).post(path);
}

describe('order-service app (no database touched)', () => {
  it('/health/live is ok and /health/ready is 503 when a dependency is down', async () => {
    const live = await request(buildApp({ logger, checks: [], ctx: await ctx() })).get(
      '/health/live',
    );
    expect(live.status).toBe(200);
    expect(live.body).toEqual({ status: 'ok', service: 'order-service' });

    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
      ctx: await ctx(),
    });
    expect((await request(app).get('/health/ready')).status).toBe(503);
  });

  it('every order route rejects an unauthenticated request before touching the database', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const [method, path] of [
      ['post', '/api/v1/orders'],
      ['post', '/api/v1/orders/pickup-recommendation'],
      ['get', '/api/v1/orders/mine'],
      ['get', `/api/v1/orders/${ID}`],
      ['post', `/api/v1/orders/${ID}/cancel`],
    ] as const) {
      expect((await send(app, method, path)).status, path).toBe(401);
    }
  });

  it('staff and admins cannot place, list or cancel student orders', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    for (const role of ['staff', 'admin'] as const) {
      const auth = await bearer(role);
      for (const [method, path] of [
        ['post', '/api/v1/orders'],
        ['post', '/api/v1/orders/pickup-recommendation'],
        ['get', '/api/v1/orders/mine'],
        ['post', `/api/v1/orders/${ID}/cancel`],
      ] as const) {
        const res = await send(app, method, path).set('Authorization', auth).send({});
        expect(res.status, `${role} ${path}`).toBe(403);
      }
    }
  });

  it('returns an empty recommendation when forecast inputs are unconfigured', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const res = await request(app)
      .post('/api/v1/orders/pickup-recommendation')
      .set('Authorization', await bearer('student'))
      .send({
        outletId: 'tower-mess',
        serviceDate: '2030-06-10',
        items: [{ menuItemId: ID, qty: 1 }],
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ recommendedSlotId: null });
  });

  it('checkout needs an Idempotency-Key UUID before anything else is looked at', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const auth = await bearer('student');
    const body = {
      outletId: 'main-canteen',
      slotId: ID,
      items: [{ menuItemId: 'm1', qty: 1 }],
      paymentMethod: 'PAY_AT_COUNTER',
    };
    const missing = await request(app).post('/api/v1/orders').set('Authorization', auth).send(body);
    expect(missing.status).toBe(400);
    expect(missing.body.error.details.reason).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const bad = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', auth)
      .set('Idempotency-Key', 'not-a-uuid')
      .send(body);
    expect(bad.status).toBe(400);
  });

  it('rejects malformed checkout bodies without touching the database', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const auth = await bearer('student');
    const ok = {
      outletId: 'main-canteen',
      slotId: ID,
      items: [{ menuItemId: 'm1', qty: 1 }],
      paymentMethod: 'PAY_AT_COUNTER',
    };
    const post = (body: object) =>
      request(app)
        .post('/api/v1/orders')
        .set('Authorization', auth)
        .set('Idempotency-Key', KEY)
        .send(body);
    expect((await post({ ...ok, items: [] })).status).toBe(400);
    expect((await post({ ...ok, items: [{ menuItemId: 'm1', qty: 11 }] })).status).toBe(400);
    expect((await post({ ...ok, items: [{ menuItemId: 'm1', qty: 0 }] })).status).toBe(400);
    expect((await post({ ...ok, slotId: 'nope' })).status).toBe(400);
    expect((await post({ ...ok, paymentMethod: 'CASH' })).status).toBe(400);
    expect((await post({ ...ok, userId: 'someone-else' })).status).toBe(400);
    expect(
      (
        await post({
          ...ok,
          items: Array.from({ length: 21 }, (_, i) => ({ menuItemId: `m${i}`, qty: 1 })),
        })
      ).status,
    ).toBe(400);
  });

  it('a malformed order id is a 400, not a database lookup', async () => {
    const app = buildApp({ logger, checks: [], ctx: await ctx() });
    const auth = await bearer('student');
    expect(
      (await request(app).get('/api/v1/orders/not-an-id').set('Authorization', auth)).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/v1/orders/not-an-id/cancel').set('Authorization', auth))
        .status,
    ).toBe(400);
  });
});
