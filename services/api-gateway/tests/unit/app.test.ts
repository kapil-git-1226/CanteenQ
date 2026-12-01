import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { UserStatus } from '@canteenq/contracts';
import {
  createAccessTokenVerifier,
  importPrivateKey,
  importPublicKey,
  signAccessToken,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp, type GatewayDeps } from '../../src/app.js';
import { isSpoofableHeader } from '../../src/middleware/sanitize-headers.js';
import type { UserStatusChecker } from '../../src/services/user-status.js';

const logger = createLogger({ service: 'test', level: 'silent' });
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pem = (k: KeyObject, type: 'pkcs8' | 'spki') => k.export({ type, format: 'pem' }).toString();

const accessSigner = async (p = pair) => ({
  privateKey: await importPrivateKey(pem(p.privateKey, 'pkcs8')),
});
const verifyAccessToken = createAccessTokenVerifier({
  publicKey: await importPublicKey(pem(pair.publicKey, 'spki')),
});

async function bearer(
  claims: { sub: string; role: 'student' | 'staff' | 'admin'; tv: number },
  p = pair,
  now?: Date,
) {
  return `Bearer ${(await signAccessToken(await accessSigner(p), claims, now)).token}`;
}

// A fake auth service that records what the gateway forwards.
let upstream: Server;
let upstreamUrl: string;
const seen: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      res.setHeader('content-type', 'application/json');
      res.setHeader('set-cookie', 'cq_refresh=abc; HttpOnly; Path=/api/v1/auth');
      res.end(
        JSON.stringify({ success: true, data: { echoed: Buffer.concat(chunks).toString() } }),
      );
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => upstream.close(() => r()));
});

const statusOk = (over: Partial<UserStatus> = {}): UserStatus => ({
  userId: 'u1',
  role: 'admin',
  outletId: null,
  isBlocked: false,
  tokenVersion: 0,
  ...over,
});

function deps(over: Partial<GatewayDeps> = {}, status?: UserStatusChecker): GatewayDeps {
  return {
    logger,
    corsOrigins: ['http://localhost:5173'],
    downstreams: [],
    targets: { auth: upstreamUrl },
    verifyAccessToken,
    userStatus: status ?? { check: async () => statusOk() },
    rateLimits: {
      auth: { windowMs: 60_000, limit: 1000 },
      general: { windowMs: 60_000, limit: 1000 },
    },
    proxyTimeoutMs: 2_000,
    ...over,
  };
}

const admin = { sub: 'u1', role: 'admin' as const, tv: 0 };
const student = { sub: 'u2', role: 'student' as const, tv: 0 };

describe('health', () => {
  it('serves /health/live and /health/ready', async () => {
    const app = buildApp(deps());
    expect((await request(app).get('/health/live')).body.status).toBe('ok');
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  it('/api/v1/health aggregates enabled downstreams and skips disabled ones', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ status: 'ok' }), { status: 200 }),
      ) as unknown as typeof fetch;
    const app = buildApp(
      deps({
        downstreams: [
          { name: 'auth', url: 'http://auth:4001' },
          { name: 'payment', url: undefined },
        ],
        fetchImpl,
      }),
    );
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.data.checks.auth.status).toBe('up');
    expect(res.body.data.checks.payment.status).toBe('not_enabled');
  });

  it('/api/v1/health is 503 with the error envelope when a downstream is down', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const app = buildApp(
      deps({ downstreams: [{ name: 'auth', url: 'http://auth:4001' }], fetchImpl }),
    );
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UNAVAILABLE');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });
});

describe('routing allowlist', () => {
  it('404 envelope for unlisted routes, including every internal path', async () => {
    const app = buildApp(deps());
    for (const path of [
      '/api/v1/orders',
      '/internal/users/abc/status',
      '/api/v1/internal/users/abc/status',
      '/api/v1/auth/internal',
    ]) {
      const res = await request(app)
        .get(path)
        .set('Authorization', await bearer(admin));
      expect(res.status, path).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    expect(seen.some((s) => s.url?.includes('internal'))).toBe(false);
  });

  it('503 SERVICE_NOT_ENABLED when the owning service has no URL', async () => {
    const app = buildApp(deps({ targets: { auth: undefined } }));
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a@b.co', password: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.error.details.reason).toBe('SERVICE_NOT_ENABLED');
  });

  it('503 envelope (no upstream details) when the service is unreachable', async () => {
    const app = buildApp(deps({ targets: { auth: 'http://127.0.0.1:1' } }));
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a@b.co', password: 'x' });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
  });

  it('allows only the configured CORS origin', async () => {
    const app = buildApp(deps());
    const good = await request(app).get('/health/live').set('Origin', 'http://localhost:5173');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const bad = await request(app).get('/health/live').set('Origin', 'http://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('proxying', () => {
  it('forwards the JSON body byte for byte and returns Set-Cookie', async () => {
    seen.length = 0;
    const app = buildApp(deps());
    const body = JSON.stringify({ email: 'a@b.co', password: randomBytes(9).toString('hex') });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('content-type', 'application/json')
      .send(body);
    expect(res.status).toBe(200);
    expect(seen.at(-1)?.body).toBe(body);
    expect(seen.at(-1)?.url).toBe('/api/v1/auth/login');
    expect(res.headers['set-cookie']?.[0]).toContain('cq_refresh=abc');
  });

  it('propagates the request id downstream', async () => {
    seen.length = 0;
    await request(buildApp(deps()))
      .post('/api/v1/auth/login')
      .set('x-request-id', 'req-12345678')
      .send({});
    expect(seen.at(-1)?.headers['x-request-id']).toBe('req-12345678');
  });
});

describe('header spoofing', () => {
  it('strips client-supplied identity and internal headers before they reach a service', async () => {
    seen.length = 0;
    const app = buildApp(deps());
    await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer(student))
      .set('x-user-id', 'attacker')
      .set('x-user-role', 'admin')
      .set('x-service-token', 'forged')
      .set('x-internal-call', '1')
      .set('x-forwarded-user', 'root')
      .set('x-authenticated-user', 'root');
    const h = seen.at(-1)!.headers;
    for (const name of [
      'x-user-id',
      'x-user-role',
      'x-service-token',
      'x-internal-call',
      'x-forwarded-user',
      'x-authenticated-user',
    ]) {
      expect(h[name], name).toBeUndefined();
    }
    expect(h['authorization']).toMatch(/^Bearer /);
  });

  it('classifies spoofable header names', () => {
    for (const n of [
      'X-User-Id',
      'x-user-role',
      'X-Service-Token',
      'x-internal-secret',
      'X-Auth-User',
      'x-forwarded-user',
    ]) {
      expect(isSpoofableHeader(n), n).toBe(true);
    }
    for (const n of ['authorization', 'x-request-id', 'user-agent', 'x-forwarded-for']) {
      expect(isSpoofableHeader(n), n).toBe(false);
    }
  });
});

describe('edge authentication', () => {
  it('401 without a token and never calls the service', async () => {
    seen.length = 0;
    const res = await request(buildApp(deps())).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(seen).toHaveLength(0);
  });

  it('401 for malformed, garbage, wrong-key and expired tokens', async () => {
    seen.length = 0;
    const app = buildApp(deps());
    const expired = await bearer(student, pair, new Date(Date.now() - 30 * 60 * 1000));
    const cases: [string, string][] = [
      ['Basic abc', 'MALFORMED_TOKEN'],
      ['Bearer not.a.jwt', 'INVALID_TOKEN'],
      [await bearer(student, other), 'INVALID_TOKEN'],
      [expired, 'TOKEN_EXPIRED'],
    ];
    for (const [header, reason] of cases) {
      const res = await request(app).get('/api/v1/auth/me').set('Authorization', header);
      expect(res.status).toBe(401);
      expect(res.body.error.details.reason).toBe(reason);
    }
    expect(seen).toHaveLength(0);
  });

  it('public auth routes need no token', async () => {
    const res = await request(buildApp(deps())).post('/api/v1/auth/register').send({});
    expect(res.status).toBe(200);
  });
});

describe('fail-closed account status on mutations', () => {
  const mutate = async (checker: UserStatusChecker) => {
    seen.length = 0;
    const app = buildApp(deps({}, checker));
    const res = await request(app)
      .post('/api/v1/admin/staff')
      .set('Authorization', await bearer(admin))
      .send({});
    return { res, forwarded: seen.length };
  };

  it('forwards when the account is live', async () => {
    const { res, forwarded } = await mutate({ check: async () => statusOk() });
    expect(res.status).toBe(200);
    expect(forwarded).toBe(1);
  });

  it('503 and no forwarding when the status lookup fails', async () => {
    const { res, forwarded } = await mutate({
      check: async () => Promise.reject(new Error('auth down')),
    });
    expect(res.status).toBe(503);
    expect(res.body.error.details.reason).toBe('ACCOUNT_STATUS_UNAVAILABLE');
    expect(forwarded).toBe(0);
  });

  it('403 for a blocked account', async () => {
    const { res, forwarded } = await mutate({ check: async () => statusOk({ isBlocked: true }) });
    expect(res.status).toBe(403);
    expect(res.body.error.details.reason).toBe('ACCOUNT_BLOCKED');
    expect(forwarded).toBe(0);
  });

  it('401 TOKEN_REVOKED on a tokenVersion or role mismatch, and for a deleted account', async () => {
    for (const status of [statusOk({ tokenVersion: 1 }), statusOk({ role: 'student' }), null]) {
      const { res, forwarded } = await mutate({ check: async () => status });
      expect(res.status).toBe(401);
      expect(res.body.error.details.reason).toBe('TOKEN_REVOKED');
      expect(forwarded).toBe(0);
    }
  });

  it('reads skip the lookup (documented short staleness)', async () => {
    const check = vi.fn().mockRejectedValue(new Error('should not be called'));
    const app = buildApp(deps({}, { check }));
    const res = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', await bearer(admin));
    expect(res.status).toBe(200);
    expect(check).not.toHaveBeenCalled();
  });
});

describe('rate limiting', () => {
  it('limits auth routes separately and returns the 429 envelope', async () => {
    const app = buildApp(
      deps({
        rateLimits: {
          auth: { windowMs: 60_000, limit: 3 },
          general: { windowMs: 60_000, limit: 1000 },
        },
      }),
    );
    for (let i = 0; i < 3; i++)
      expect((await request(app).post('/api/v1/auth/login').send({})).status).toBe(200);
    const blocked = await request(app).post('/api/v1/auth/login').send({});
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.body.error.details.limiter).toBe('auth');
    expect(blocked.body.requestId).toBe(blocked.headers['x-request-id']);
    // The general limiter is independent: authenticated reads still work.
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', await bearer(student));
    expect(me.status).toBe(200);
  });

  it('applies the general limiter to bearer routes', async () => {
    const app = buildApp(
      deps({
        rateLimits: {
          auth: { windowMs: 60_000, limit: 1000 },
          general: { windowMs: 60_000, limit: 2 },
        },
      }),
    );
    const auth = await bearer(student);
    for (let i = 0; i < 2; i++)
      expect((await request(app).get('/api/v1/auth/me').set('Authorization', auth)).status).toBe(
        200,
      );
    expect((await request(app).get('/api/v1/auth/me').set('Authorization', auth)).status).toBe(429);
  });
});
