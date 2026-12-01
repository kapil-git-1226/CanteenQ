import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

const logger = createLogger({ service: 'test', level: 'silent' });

describe('notification-service', () => {
  it('/health/live is ok', async () => {
    const res = await request(buildApp({ logger, checks: [] })).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'notification-service' });
  });

  it('/health/ready is 503 when a dependency is down', async () => {
    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.dep.status).toBe('down');
  });

  it('exposes no domain endpoints yet (404 envelope)', async () => {
    const res = await request(buildApp({ logger, checks: [] })).get('/api/v1/anything');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.requestId).toBeTruthy();
  });
});
