import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  EnvValidationError,
  Lifecycle,
  backoffDelay,
  createBaseApp,
  finalizeApp,
  parseEnv,
  probeDownstream,
  retryWithBackoff,
} from '../src/index.js';

const logger = createLogger({ service: 'test', level: 'silent' });

function build(opts: Partial<Parameters<typeof createBaseApp>[0]> = {}) {
  const app = createBaseApp({ service: 'test-service', logger, ...opts });
  app.get('/boom', () => {
    throw new Error('secret internal detail');
  });
  app.get('/app-error', () => {
    throw new AppError('CONFLICT', 'state conflict', { a: 1 });
  });
  app.get('/zod', () => {
    z.object({ n: z.number() }).parse({ n: 'x' });
  });
  app.post('/echo', (req, res) => {
    res.json(req.body);
  });
  return finalizeApp(app);
}

describe('health endpoints', () => {
  it('/health/live returns ok', async () => {
    const res = await request(build()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'test-service' });
  });

  it('/health/ready is 200 when all checks pass', async () => {
    const app = build({ checks: [{ name: 'dep', check: async () => undefined }] });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.dep.status).toBe('up');
  });

  it('/health/ready is 503 when a required check fails', async () => {
    const app = build({
      checks: [
        {
          name: 'dep',
          check: async () => {
            throw new Error('nope');
          },
        },
      ],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('down');
    expect(res.body.checks.dep.error).toBe('nope');
  });

  it('optional check failure reports degraded but ready', async () => {
    const app = build({
      checks: [
        {
          name: 'opt',
          optional: true,
          check: async () => {
            throw new Error('x');
          },
        },
      ],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
  });

  it('/health/ready is 503 while shutting down', async () => {
    const lifecycle = new Lifecycle();
    const app = build({ lifecycle });
    await lifecycle.shutdown(logger);
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.reason).toBe('shutting_down');
  });
});

describe('request id', () => {
  it('generates an id when none is supplied', async () => {
    const res = await request(build()).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('echoes a valid inbound id', async () => {
    const res = await request(build()).get('/health/live').set('x-request-id', 'abc12345-req');
    expect(res.headers['x-request-id']).toBe('abc12345-req');
  });

  it('replaces an invalid inbound id', async () => {
    const res = await request(build())
      .get('/health/live')
      .set('x-request-id', 'bad id\twith space');
    expect(res.headers['x-request-id']).not.toContain(' ');
  });
});

describe('error envelope', () => {
  it('404 uses the envelope with requestId', async () => {
    const res = await request(build()).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('AppError maps to its status and details', async () => {
    const res = await request(build()).get('/app-error');
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: 'CONFLICT',
      message: 'state conflict',
      details: { a: 1 },
    });
  });

  it('ZodError maps to 400', async () => {
    const res = await request(build()).get('/zod');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('unexpected errors are 500 and do not leak details', async () => {
    const res = await request(build()).get('/boom');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret internal detail');
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('malformed JSON is 400', async () => {
    const res = await request(build())
      .post('/echo')
      .set('content-type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('oversized body is 400', async () => {
    const res = await request(build({ jsonLimit: '1kb' }))
      .post('/echo')
      .send({ big: 'x'.repeat(5000) });
    expect(res.status).toBe(400);
  });

  it('sets security headers', async () => {
    const res = await request(build()).get('/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('parseEnv', () => {
  const schema = z.object({
    NODE_ENV: z.enum(['development', 'production']),
    SECRET: z.string().min(8),
  });

  it('returns parsed values', () => {
    expect(parseEnv(schema, { NODE_ENV: 'development', SECRET: 'abcdefgh' }).SECRET).toBe(
      'abcdefgh',
    );
  });

  it('throws naming the variable but not the value', () => {
    try {
      parseEnv(schema, { NODE_ENV: 'development', SECRET: 'short' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EnvValidationError);
      expect((e as Error).message).toContain('SECRET');
      expect((e as Error).message).not.toContain('short');
    }
  });

  it('rejects placeholder secrets in production', () => {
    expect(() => parseEnv(schema, { NODE_ENV: 'production', SECRET: 'SERVICE_PASSWORD' })).toThrow(
      /placeholder/,
    );
  });
});

describe('retryWithBackoff', () => {
  it('retries until success', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('a'))
      .mockRejectedValueOnce(new Error('b'))
      .mockResolvedValue('ok');
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(retryWithBackoff(fn, { name: 't', logger, sleep })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('gives up after maxAttempts', async () => {
    const fn = vi.fn().mockRejectedValue(new Error('always'));
    await expect(
      retryWithBackoff(fn, { name: 't', logger, maxAttempts: 3, sleep: async () => undefined }),
    ).rejects.toThrow('always');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('backoff is bounded by the cap', () => {
    for (let a = 1; a < 40; a++)
      expect(backoffDelay(a, 500, 10_000, () => 0.999)).toBeLessThanOrEqual(10_000 + 250);
  });
});

describe('probeDownstream', () => {
  it('reports not_enabled without a url', async () => {
    expect(await probeDownstream({ name: 'x', url: undefined }, 'r')).toEqual({
      status: 'not_enabled',
    });
  });

  it('reports up when downstream is ready', async () => {
    const f = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
    const r = await probeDownstream(
      { name: 'x', url: 'http://x:1' },
      'r',
      1000,
      f as unknown as typeof fetch,
    );
    expect(r.status).toBe('up');
  });

  it('reports down on HTTP 503 and on network error', async () => {
    const f503 = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }));
    expect(
      (
        await probeDownstream(
          { name: 'x', url: 'http://x:1' },
          'r',
          1000,
          f503 as unknown as typeof fetch,
        )
      ).status,
    ).toBe('down');
    const fErr = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const r = await probeDownstream(
      { name: 'x', url: 'http://x:1' },
      'r',
      1000,
      fErr as unknown as typeof fetch,
    );
    expect(r).toMatchObject({ status: 'down', error: 'ECONNREFUSED' });
  });
});
