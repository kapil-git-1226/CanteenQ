import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';

const logger = createLogger({ service: 'test', level: 'silent' });
const ok = () =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));

describe('api-gateway', () => {
  it('serves /health/live and /health/ready', async () => {
    const app = buildApp({ logger, corsOrigins: [], downstreams: [] });
    expect((await request(app).get('/health/live')).body.status).toBe('ok');
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  it('/api/v1/health aggregates enabled downstreams and skips disabled ones', async () => {
    const fetchImpl = ok() as unknown as typeof fetch;
    const app = buildApp({
      logger,
      corsOrigins: [],
      downstreams: [
        { name: 'auth', url: 'http://auth:4001' },
        { name: 'payment', url: undefined },
      ],
      fetchImpl,
    });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.checks.auth.status).toBe('up');
    expect(res.body.data.checks.payment.status).toBe('not_enabled');
  });

  it('/api/v1/health is 503 with the error envelope when a downstream is down', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const app = buildApp({
      logger,
      corsOrigins: [],
      downstreams: [{ name: 'auth', url: 'http://auth:4001' }],
      fetchImpl,
    });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('UNAVAILABLE');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('returns the 404 envelope for unknown routes', async () => {
    const app = buildApp({ logger, corsOrigins: [], downstreams: [] });
    const res = await request(app).get('/api/v1/orders');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('allows only the configured CORS origin', async () => {
    const app = buildApp({ logger, corsOrigins: ['http://localhost:5173'], downstreams: [] });
    const good = await request(app).get('/health/live').set('Origin', 'http://localhost:5173');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const bad = await request(app).get('/health/live').set('Origin', 'http://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
