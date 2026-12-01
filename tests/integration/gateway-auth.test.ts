import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createAccessTokenVerifier,
  importPrivateKey,
  importPublicKey,
  verifyAccessToken,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp as buildGateway, type GatewayDeps } from '../../services/api-gateway/src/app.js';
import { UserStatusClient } from '../../services/api-gateway/src/services/user-status.js';
import { UserModel } from '../../services/auth-service/src/models/user.model.js';
import {
  TEST_PASSWORD,
  WRONG_PASSWORD,
  asCookie,
  cleanupAuthDb,
  connectAuthDb,
  emailFor,
  insertUser,
  makeHarness,
  refreshCookie,
  type Harness,
} from './helpers/auth.js';

const logger = createLogger({ service: 'gateway-it', level: 'silent' });
const authz = (t: string) => `Bearer ${t}`;

let h: Harness;
let authServer: Server;
let authUrl: string;
let gatewayDeps: GatewayDeps;
let gateway: ReturnType<typeof buildGateway>;

async function gatewayWith(over: Partial<GatewayDeps> = {}) {
  return buildGateway({ ...gatewayDeps, ...over });
}

beforeAll(async () => {
  await connectAuthDb();
  h = await makeHarness();
  authServer = createServer(h.app);
  await new Promise<void>((r) => authServer.listen(0, '127.0.0.1', r));
  authUrl = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;

  const publicKey = await importPublicKey(h.accessPublicPem);
  gatewayDeps = {
    logger,
    corsOrigins: ['http://localhost:5173'],
    downstreams: [{ name: 'auth', url: authUrl }],
    targets: { auth: authUrl },
    verifyAccessToken: createAccessTokenVerifier({ publicKey }),
    userStatus: new UserStatusClient({
      authUrl,
      privateKey: await importPrivateKey(h.gatewayPrivatePem),
      issuer: 'api-gateway',
      audience: 'auth-service',
    }),
    rateLimits: {
      auth: { windowMs: 60_000, limit: 1000 },
      general: { windowMs: 60_000, limit: 1000 },
    },
    proxyTimeoutMs: 3_000,
  };
  gateway = buildGateway(gatewayDeps);
});

afterAll(async () => {
  await new Promise<void>((r) => authServer.close(() => r()));
  await cleanupAuthDb();
});

const login = (app: typeof gateway, email: string, password = TEST_PASSWORD) =>
  request(app).post('/api/v1/auth/login').send({ email, password });

describe('login for each role through the gateway', () => {
  it('admin, staff and student all authenticate and receive role-correct tokens', async () => {
    await insertUser('gw-admin', 'admin');
    await insertUser('gw-staff', 'staff', { outletId: 'main-canteen' });
    await insertUser('gw-student', 'student');
    for (const [label, role, outletId] of [
      ['gw-admin', 'admin', undefined],
      ['gw-staff', 'staff', 'main-canteen'],
      ['gw-student', 'student', undefined],
    ] as const) {
      const res = await login(gateway, emailFor(label));
      expect(res.status, label).toBe(200);
      expect(res.body.data.user.role).toBe(role);
      const claims = await verifyAccessToken(res.body.data.accessToken, {
        publicKey: await importPublicKey(h.accessPublicPem),
      });
      expect(claims.role).toBe(role);
      expect(claims.outletId).toBe(outletId);
      expect(refreshCookie(res)?.raw).toMatch(/HttpOnly/i);
      expect(refreshCookie(res)?.raw).toMatch(/SameSite=Lax/i);
    }
  });

  it('register through the gateway creates a student and refuses privilege fields', async () => {
    const ok = await request(gateway)
      .post('/api/v1/auth/register')
      .send({ name: 'Gate Student', email: emailFor('gw-reg'), password: TEST_PASSWORD });
    expect(ok.status).toBe(201);
    expect(ok.body.data.user.role).toBe('student');
    const bad = await request(gateway)
      .post('/api/v1/auth/register')
      .send({
        name: 'Gate Evil',
        email: emailFor('gw-evil'),
        password: TEST_PASSWORD,
        role: 'admin',
      });
    expect(bad.status).toBe(400);
    expect(await UserModel.countDocuments({ email: emailFor('gw-evil') })).toBe(0);
  });
});

describe('sessions through the gateway', () => {
  it('rotates, serves /me, and logs out (cookie and bearer both flow through)', async () => {
    const first = await login(gateway, emailFor('gw-student'));
    const me = await request(gateway)
      .get('/api/v1/auth/me')
      .set('Authorization', authz(first.body.data.accessToken));
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe(emailFor('gw-student'));

    const rotated = await request(gateway)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(refreshCookie(first)!.value));
    expect(rotated.status).toBe(200);
    const out = await request(gateway)
      .post('/api/v1/auth/logout')
      .set('Cookie', asCookie(refreshCookie(rotated)!.value));
    expect(out.status).toBe(200);
    expect(
      (
        await request(gateway)
          .post('/api/v1/auth/refresh')
          .set('Cookie', asCookie(refreshCookie(rotated)!.value))
      ).status,
    ).toBe(401);
  });

  it('concurrent refreshes through the gateway: one winner, the rest 409 REFRESH_IN_PROGRESS', async () => {
    const first = await login(gateway, emailFor('gw-student'));
    const cookie = asCookie(refreshCookie(first)!.value);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(gateway).post('/api/v1/auth/refresh').set('Cookie', cookie),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const losers = results.filter((r) => r.status === 409);
    expect(losers).toHaveLength(4);
    expect(losers.every((r) => r.body.error.details.reason === 'REFRESH_IN_PROGRESS')).toBe(true);
  });

  it('refresh from a foreign Origin is refused by the owner through the gateway', async () => {
    const first = await login(gateway, emailFor('gw-student'));
    const res = await request(gateway)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(refreshCookie(first)!.value))
      .set('Origin', 'http://evil.example');
    expect(res.status).toBe(403);
  });

  it('CORS preflight allows the app origin with credentials and nobody else', async () => {
    const ok = await request(gateway)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const bad = await request(gateway)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('propagates the request id end to end', async () => {
    const res = await request(gateway)
      .post('/api/v1/auth/login')
      .set('x-request-id', 'trace-abc-12345')
      .send({ email: emailFor('nobody'), password: 'x' });
    expect(res.status).toBe(401);
    expect(res.headers['x-request-id']).toBe('trace-abc-12345');
    expect(res.body.requestId).toBe('trace-abc-12345');
  });
});

describe('role guards and header spoofing through the gateway', () => {
  it('401 without a token, 403 for a student and staff on admin routes, 200 for admin', async () => {
    const student = (await login(gateway, emailFor('gw-student'))).body.data.accessToken as string;
    const staff = (await login(gateway, emailFor('gw-staff'))).body.data.accessToken as string;
    const admin = (await login(gateway, emailFor('gw-admin'))).body.data.accessToken as string;
    expect((await request(gateway).get('/api/v1/admin/users')).status).toBe(401);
    expect(
      (await request(gateway).get('/api/v1/admin/users').set('Authorization', authz(student)))
        .status,
    ).toBe(403);
    expect(
      (await request(gateway).get('/api/v1/admin/users').set('Authorization', authz(staff))).status,
    ).toBe(403);
    expect(
      (await request(gateway).get('/api/v1/admin/users').set('Authorization', authz(admin))).status,
    ).toBe(200);
  });

  it('spoofed identity headers do not elevate a student', async () => {
    const student = (await login(gateway, emailFor('gw-student'))).body.data.accessToken as string;
    const res = await request(gateway)
      .get('/api/v1/admin/users')
      .set('Authorization', authz(student))
      .set('x-user-role', 'admin')
      .set('x-user-id', 'anyone')
      .set('x-service-token', await h.serviceToken())
      .set('x-internal-call', 'true');
    expect(res.status).toBe(403);
  });

  it('invalid, tampered and wrong-algorithm tokens are rejected at the edge', async () => {
    const good = (await login(gateway, emailFor('gw-admin'))).body.data.accessToken as string;
    const [hd, , sig] = good.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        sub: 'x',
        role: 'admin',
        tv: 0,
        iss: 'canteenq-auth',
        aud: 'canteenq-api',
        exp: 9999999999,
        iat: 1,
        jti: 'j',
      }),
    ).toString('base64url');
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${forged}.`;
    for (const t of [`${hd}.${forged}.${sig}`, none, 'a.b.c', `${good}x`]) {
      const res = await request(gateway).get('/api/v1/admin/users').set('Authorization', authz(t));
      expect(res.status, t.slice(0, 20)).toBe(401);
    }
  });

  it('internal routes are not reachable through the gateway, even with a valid service token', async () => {
    const t = await h.serviceToken();
    const u = await UserModel.findOne({ email: emailFor('gw-student') }).lean();
    for (const path of [
      `/internal/users/${u!._id}/status`,
      `/api/v1/internal/users/${u!._id}/status`,
    ]) {
      const res = await request(gateway).get(path).set('x-service-token', t);
      expect(res.status, path).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('the owner itself refuses internal calls without a valid service token', async () => {
    const u = await UserModel.findOne({ email: emailFor('gw-student') }).lean();
    const direct = await request(authServer).get(`/internal/users/${u!._id}/status`);
    expect(direct.status).toBe(401);
  });
});

describe('live account status on mutations (real service-token lookup)', () => {
  it('admin can create staff through the gateway (lookup succeeds)', async () => {
    const admin = (await login(gateway, emailFor('gw-admin'))).body.data.accessToken as string;
    const res = await request(gateway)
      .post('/api/v1/admin/staff')
      .set('Authorization', authz(admin))
      .send({
        name: 'Gate Kitchen',
        email: emailFor('gw-kitchen'),
        password: TEST_PASSWORD,
        outletId: 'main-canteen',
      });
    expect(res.status).toBe(201);
  });

  it('a blocked user is stopped at the gateway on mutations, before the owner', async () => {
    const tmp = await insertUser('gw-blocked-admin', 'admin');
    const t = (await login(gateway, tmp.email)).body.data.accessToken as string;
    await UserModel.updateOne({ _id: tmp.id }, { $set: { isBlocked: true } }); // no tokenVersion bump: only the live lookup can catch it
    const res = await request(gateway)
      .post('/api/v1/admin/staff')
      .set('Authorization', authz(t))
      .send({
        name: 'Should Not Exist',
        email: emailFor('gw-ghost'),
        password: TEST_PASSWORD,
        outletId: 'main-canteen',
      });
    expect(res.status).toBe(403);
    expect(res.body.error.details.reason).toBe('ACCOUNT_BLOCKED');
    expect(await UserModel.countDocuments({ email: emailFor('gw-ghost') })).toBe(0);
  });

  it('a demoted admin token is revoked on mutation (tokenVersion mismatch)', async () => {
    const tmp = await insertUser('gw-demoted', 'admin');
    const t = (await login(gateway, tmp.email)).body.data.accessToken as string;
    await UserModel.updateOne(
      { _id: tmp.id },
      { $set: { role: 'student' }, $inc: { tokenVersion: 1 } },
    );
    const res = await request(gateway)
      .post('/api/v1/admin/staff')
      .set('Authorization', authz(t))
      .send({
        name: 'Nope Nope',
        email: emailFor('gw-ghost2'),
        password: TEST_PASSWORD,
        outletId: 'main-canteen',
      });
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('TOKEN_REVOKED');
  });

  it('fails closed (503) when the status lookup is unavailable, and nothing is created', async () => {
    const deadStatus = new UserStatusClient({
      authUrl: 'http://127.0.0.1:1',
      privateKey: await importPrivateKey(h.gatewayPrivatePem),
      issuer: 'api-gateway',
      audience: 'auth-service',
      timeoutMs: 500,
    });
    const gw = await gatewayWith({ userStatus: deadStatus });
    const admin = (await login(gw, emailFor('gw-admin'))).body.data.accessToken as string;
    const res = await request(gw)
      .post('/api/v1/admin/staff')
      .set('Authorization', authz(admin))
      .send({
        name: 'Closed Fail',
        email: emailFor('gw-ghost3'),
        password: TEST_PASSWORD,
        outletId: 'main-canteen',
      });
    expect(res.status).toBe(503);
    expect(res.body.error.details.reason).toBe('ACCOUNT_STATUS_UNAVAILABLE');
    expect(await UserModel.countDocuments({ email: emailFor('gw-ghost3') })).toBe(0);
    // Reads accept the documented staleness and still work.
    expect(
      (await request(gw).get('/api/v1/admin/users').set('Authorization', authz(admin))).status,
    ).toBe(200);
  });

  it('a forged service token cannot be used to read status from the owner', async () => {
    const forgedClient = new UserStatusClient({
      authUrl,
      privateKey: await importPrivateKey(h.gatewayPrivatePem),
      issuer: 'rogue-service', // not in the owner's allowlist
      audience: 'auth-service',
    });
    await expect(forgedClient.check('aaaaaaaaaaaaaaaaaaaaaaaa', 'req-1')).rejects.toThrow(/403/);
  });
});

describe('rate limiting through the gateway', () => {
  it('429s the auth routes after the limit while other routes keep working', async () => {
    const gw = await gatewayWith({
      rateLimits: {
        auth: { windowMs: 60_000, limit: 4 },
        general: { windowMs: 60_000, limit: 1000 },
      },
    });
    for (let i = 0; i < 4; i++)
      expect((await login(gw, emailFor('nobody'), WRONG_PASSWORD)).status).toBe(401);
    const limited = await login(gw, emailFor('nobody'), WRONG_PASSWORD);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.headers['ratelimit-policy'] ?? limited.headers['ratelimit']).toBeTruthy();
    const admin = (await login(gateway, emailFor('gw-admin'))).body.data.accessToken as string;
    expect(
      (await request(gw).get('/api/v1/auth/me').set('Authorization', authz(admin))).status,
    ).toBe(200);
  });
});
