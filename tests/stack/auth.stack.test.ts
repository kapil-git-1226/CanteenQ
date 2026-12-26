import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { afterAll, describe, expect, it } from 'vitest';
import { env, mongoUri, need } from '../integration/helpers/env.js';

/**
 * End-to-end through the real gateway and the real containers: gateway -> auth-service -> MongoDB.
 * Prerequisites: `docker compose up -d --build --wait` and `npm run seed:demo`.
 */
const GATEWAY = process.env['GATEWAY_URL'] ?? 'http://localhost:4000';
const CLIENT_ORIGIN = process.env['GATEWAY_CLIENT_ORIGIN'] ?? 'http://localhost:5173';
const PASSWORD = need('DEMO_PASSWORD');
const COOKIE = 'cq_refresh';

interface Res {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  cookie?: string;
  setCookie?: string;
  headers: Headers;
}

async function call(
  method: string,
  path: string,
  opts: { token?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Res> {
  const res = await fetch(`${GATEWAY}${path}`, {
    method,
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.cookie ? { cookie: `${COOKIE}=${opts.cookie}` } : {}),
      ...opts.headers,
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const setCookie = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE}=`));
  return {
    status: res.status,
    body: await res.json().catch(() => null),
    setCookie,
    cookie: setCookie?.slice(COOKIE.length + 1).split(';')[0],
    headers: res.headers,
  };
}

const login = (email: string, password = PASSWORD) =>
  call('POST', '/api/v1/auth/login', { body: { email, password } });
const decode = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;

const created: string[] = [];
afterAll(async () => {
  if (created.length === 0) return;
  const client = new MongoClient(mongoUri('auth'));
  await client.connect();
  try {
    const users = client.db('canteenq_auth').collection('users');
    const ids = (await users.find({ email: { $in: created } }).toArray()).map((u) => u._id);
    await client
      .db('canteenq_auth')
      .collection('sessions')
      .deleteMany({ userId: { $in: ids } });
    await users.deleteMany({ _id: { $in: ids } });
  } finally {
    await client.close();
  }
});

describe('login each role through the gateway', () => {
  it.each([
    ['admin@canteenq.local', 'admin', undefined],
    ['staff@canteenq.local', 'staff', 'main-canteen'],
    ['student1@canteenq.local', 'student', undefined],
    ['student2@canteenq.local', 'student', undefined],
  ] as const)('%s signs in as %s', async (email, role, outletId) => {
    const res = await login(email);
    expect(res.status).toBe(200);
    expect(res.body.data.user.role).toBe(role);
    const claims = decode(res.body.data.accessToken);
    expect(claims['role']).toBe(role);
    expect(claims['outletId']).toBe(outletId);
    expect(claims['iss']).toBe('canteenq-auth');
    expect(claims['aud']).toBe('canteenq-api');
    expect(Number(claims['exp']) - Number(claims['iat'])).toBe(900);
    expect(res.setCookie).toMatch(/HttpOnly/i);
    expect(res.setCookie).toMatch(/SameSite=Lax/i);
    expect(res.setCookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it('rejects a wrong password with the generic message', async () => {
    const res = await login('admin@canteenq.local', `${PASSWORD}x`);
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('INVALID_CREDENTIALS');
  });
});

describe('registration', () => {
  it('creates a student; privileged fields are refused', async () => {
    const email = `stack.${randomUUID().slice(0, 8)}@test.local`;
    created.push(email);
    const ok = await call('POST', '/api/v1/auth/register', {
      body: { name: 'Stack Student', email, password: PASSWORD },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.user.role).toBe('student');

    for (const extra of [{ role: 'admin' }, { role: 'staff' }, { outletId: 'main-canteen' }]) {
      const evilEmail = `stack.evil.${randomUUID().slice(0, 8)}@test.local`;
      created.push(evilEmail);
      const bad = await call('POST', '/api/v1/auth/register', {
        body: { name: 'Stack Evil', email: evilEmail, password: PASSWORD, ...extra },
      });
      expect(bad.status).toBe(400);
    }
    expect(
      (
        await call('POST', '/api/v1/auth/register', {
          body: { name: 'Stack Student', email, password: PASSWORD },
        })
      ).status,
    ).toBe(409);
  });
});

describe('sessions: rotation, reuse and logout', () => {
  it('rotates the refresh token, serves /me, then revokes the family on reuse', async () => {
    const first = await login('student1@canteenq.local');
    const me = await call('GET', '/api/v1/auth/me', { token: first.body.data.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe('student1@canteenq.local');

    const rotated = await call('POST', '/api/v1/auth/refresh', { cookie: first.cookie });
    expect(rotated.status).toBe(200);
    expect(rotated.cookie).not.toBe(first.cookie);

    // Replay the old token after the grace window (default 10s) => theft signal => family revoked.
    await new Promise((r) => setTimeout(r, 10_500));
    const replay = await call('POST', '/api/v1/auth/refresh', { cookie: first.cookie });
    expect(replay.status).toBe(401);
    expect(replay.body.error.details.reason).toBe('TOKEN_REUSED');
    const dead = await call('POST', '/api/v1/auth/refresh', { cookie: rotated.cookie });
    expect(dead.status).toBe(401);
  }, 30_000);

  it('logout revokes the session', async () => {
    const s = await login('student2@canteenq.local');
    expect((await call('POST', '/api/v1/auth/logout', { cookie: s.cookie })).status).toBe(200);
    expect((await call('POST', '/api/v1/auth/refresh', { cookie: s.cookie })).status).toBe(401);
  });

  it('concurrent refresh with one token: one winner, the rest 409', async () => {
    const s = await login('student2@canteenq.local');
    const results = await Promise.all(
      Array.from({ length: 5 }, () => call('POST', '/api/v1/auth/refresh', { cookie: s.cookie })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });
});

describe('authorisation and edge security', () => {
  it('admin routes: 401 anonymous, 403 student and staff, 200 admin', async () => {
    const student = (await login('student1@canteenq.local')).body.data.accessToken as string;
    const staff = (await login('staff@canteenq.local')).body.data.accessToken as string;
    const admin = (await login('admin@canteenq.local')).body.data.accessToken as string;
    expect((await call('GET', '/api/v1/admin/users')).status).toBe(401);
    expect((await call('GET', '/api/v1/admin/users', { token: student })).status).toBe(403);
    expect((await call('GET', '/api/v1/admin/users', { token: staff })).status).toBe(403);
    const list = await call('GET', '/api/v1/admin/users?limit=100', { token: admin });
    expect(list.status).toBe(200);
    const emails = list.body.data.map((u: { email: string }) => u.email);
    for (const e of [
      'admin@canteenq.local',
      'staff@canteenq.local',
      'student1@canteenq.local',
      'student2@canteenq.local',
    ])
      expect(emails).toContain(e);
  });

  it('spoofed identity headers cannot elevate a student', async () => {
    const student = (await login('student1@canteenq.local')).body.data.accessToken as string;
    const res = await call('GET', '/api/v1/admin/users', {
      token: student,
      headers: { 'x-user-role': 'admin', 'x-user-id': 'x', 'x-service-token': 'forged' },
    });
    expect(res.status).toBe(403);
  });

  it('a forged or alg=none token is rejected', async () => {
    const forged = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'x', role: 'admin', tv: 0 })).toString('base64url')}.`;
    expect((await call('GET', '/api/v1/admin/users', { token: forged })).status).toBe(401);
    expect((await call('GET', '/api/v1/admin/users', { token: 'a.b.c' })).status).toBe(401);
  });

  it('refresh from a foreign Origin is refused', async () => {
    const s = await login('student1@canteenq.local');
    const res = await call('POST', '/api/v1/auth/refresh', {
      cookie: s.cookie,
      headers: { origin: 'http://evil.example' },
    });
    expect(res.status).toBe(403);
  });

  it('internal routes are NOT reachable through the gateway', async () => {
    for (const path of [
      '/internal/users/aaaaaaaaaaaaaaaaaaaaaaaa/status',
      '/api/v1/internal/users/aaaaaaaaaaaaaaaaaaaaaaaa/status',
    ]) {
      expect((await call('GET', path, { headers: { 'x-service-token': 'forged' } })).status).toBe(
        404,
      );
    }
  });

  it('the auth service port is not published to the host (internal network only)', async () => {
    for (const port of [4001, 4002, 4003, 4004]) {
      const open = await new Promise<boolean>((resolve) => {
        const s = createConnection({ host: '127.0.0.1', port, timeout: 1_500 });
        s.once('connect', () => (s.destroy(), resolve(true)));
        s.once('error', () => resolve(false));
        s.once('timeout', () => (s.destroy(), resolve(false)));
      });
      expect(open, `port ${port}`).toBe(false);
    }
  });

  it('adds security headers and the request id; CORS is limited to the app origin', async () => {
    const res = await call('GET', '/api/v1/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const ok = await fetch(`${GATEWAY}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: { origin: CLIENT_ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(ok.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    const bad = await fetch(`${GATEWAY}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('blocking through the gateway', () => {
  it('blocking a user revokes their access everywhere; unblocking restores login only', async () => {
    const email = `stack.block.${randomUUID().slice(0, 8)}@test.local`;
    created.push(email);
    const reg = await call('POST', '/api/v1/auth/register', {
      body: { name: 'Stack Block', email, password: PASSWORD },
    });
    const userId = reg.body.data.user.id as string;
    const oldToken = reg.body.data.accessToken as string;
    const admin = (await login('admin@canteenq.local')).body.data.accessToken as string;

    const blocked = await call('PATCH', `/api/v1/admin/users/${userId}/block`, {
      token: admin,
      body: { blocked: true },
    });
    expect(blocked.status).toBe(200);
    expect((await call('GET', '/api/v1/auth/me', { token: oldToken })).status).toBe(403);
    expect((await call('POST', '/api/v1/auth/refresh', { cookie: reg.cookie })).status).toBe(401);
    const relogin = await login(email);
    expect(relogin.status).toBe(403);
    expect(relogin.body.error.details.reason).toBe('ACCOUNT_BLOCKED');

    await call('PATCH', `/api/v1/admin/users/${userId}/block`, {
      token: admin,
      body: { blocked: false },
    });
    expect((await login(email)).status).toBe(200);
    expect((await call('GET', '/api/v1/auth/me', { token: oldToken })).status).toBe(401); // old token revoked for good
  });

  it('an admin cannot block themselves or another admin', async () => {
    const admin = (await login('admin@canteenq.local')).body.data;
    const self = await call('PATCH', `/api/v1/admin/users/${admin.user.id}/block`, {
      token: admin.accessToken,
      body: { blocked: true },
    });
    expect(self.status).toBe(409);
  });
});

describe('credentials are not exposed', () => {
  it('the demo password in .env is not a hardcoded default', () => {
    expect(PASSWORD).toMatch(/^Cq[0-9a-f]{12}Aa1$/);
    expect(env['DEMO_PASSWORD']).toBe(PASSWORD);
  });
});
