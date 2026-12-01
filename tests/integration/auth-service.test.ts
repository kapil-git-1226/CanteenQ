import { createHash } from 'node:crypto';
import { verifyAccessToken, importPublicKey } from '@canteenq/http-common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionModel } from '../../services/auth-service/src/models/session.model.js';
import { UserModel } from '../../services/auth-service/src/models/user.model.js';
import {
  TEST_PASSWORD,
  WRONG_PASSWORD,
  randomPassword,
  asCookie,
  cleanupAuthDb,
  connectAuthDb,
  emailFor,
  insertUser,
  makeHarness,
  refreshCookie,
  run,
  sleep,
  type Harness,
} from './helpers/auth.js';

const register = (h: Harness, label: string, extra: object = {}) =>
  request(h.app)
    .post('/api/v1/auth/register')
    .send({ name: `Student ${label}`, email: emailFor(label), password: TEST_PASSWORD, ...extra });

const login = (h: Harness, email: string, password = TEST_PASSWORD) =>
  request(h.app).post('/api/v1/auth/login').send({ email, password });

const authz = (token: string) => `Bearer ${token}`;

let h: Harness;

beforeAll(async () => {
  await connectAuthDb();
  h = await makeHarness();
});
afterAll(cleanupAuthDb);

describe('registration', () => {
  it('creates a student, returns an access token and sets a hardened refresh cookie', async () => {
    const res = await register(h, 'reg1', { rollNo: '21CS001', phone: '+919876543210' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user).toMatchObject({
      role: 'student',
      email: emailFor('reg1'),
      isBlocked: false,
      outletId: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
    expect(res.headers['cache-control']).toBe('no-store');

    const cookie = refreshCookie(res);
    expect(cookie?.raw).toMatch(/HttpOnly/i);
    expect(cookie?.raw).toMatch(/SameSite=Lax/i);
    expect(cookie?.raw).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie?.raw).not.toMatch(/Secure/i); // local HTTP config, covered separately below
    expect(cookie?.raw).toMatch(/Expires=/);

    const claims = await verifyAccessToken(res.body.data.accessToken, {
      publicKey: h.ctx.keys.accessPublic,
    });
    expect(claims).toMatchObject({ role: 'student', tv: 0, sub: res.body.data.user.id });
    expect(res.body.data.expiresIn).toBe(900);
  });

  it('marks the refresh cookie Secure when configured (production setting)', async () => {
    const secure = await makeHarness({ cookieSecure: true });
    const res = await register(secure, 'reg-secure');
    expect(refreshCookie(res)?.raw).toMatch(/Secure/i);
  });

  it('stores a bcrypt hash, never the password', async () => {
    await register(h, 'hash1');
    const doc = await UserModel.findOne({ email: emailFor('hash1') }).lean();
    expect(doc?.passwordHash).toMatch(/^\$2[aby]\$04\$/); // cost 4 in tests; production enforces >= 12
    expect(doc?.passwordHash).not.toContain(TEST_PASSWORD);
  });

  it('CANNOT create staff or admin: a role/outlet/privilege field is rejected, not ignored', async () => {
    for (const [i, extra] of [
      { role: 'admin' },
      { role: 'staff' },
      { outletId: 'main-canteen' },
      { isBlocked: false },
      { tokenVersion: 5 },
    ].entries()) {
      const res = await register(h, `esc${i}`, extra);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(await UserModel.countDocuments({ email: emailFor(`esc${i}`) })).toBe(0);
    }
  });

  it('409 EMAIL_TAKEN for a duplicate, case-insensitively', async () => {
    await register(h, 'dup');
    const res = await request(h.app)
      .post('/api/v1/auth/register')
      .send({ name: 'Dup Two', email: emailFor('dup').toUpperCase(), password: TEST_PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('EMAIL_TAKEN');
  });

  it('rejects weak passwords and malformed input with field details', async () => {
    const weak = await request(h.app)
      .post('/api/v1/auth/register')
      .send({ name: 'Weak One', email: emailFor('weak'), password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.details[0].path).toBe('password');
    expect(
      (
        await request(h.app)
          .post('/api/v1/auth/register')
          .send('not json')
          .set('content-type', 'application/json')
      ).status,
    ).toBe(400);
  });

  it('enforces ALLOWED_EMAIL_DOMAIN when configured', async () => {
    const restricted = await makeHarness({ allowedEmailDomain: 'college.edu' });
    const bad = await register(restricted, 'dom1');
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.reason).toBe('EMAIL_DOMAIN_NOT_ALLOWED');
    const ok = await request(restricted.app)
      .post('/api/v1/auth/register')
      .send({ name: 'Domain Ok', email: `it${run}.dom2@college.edu`, password: TEST_PASSWORD });
    expect(ok.status).toBe(201);
    await UserModel.deleteMany({ email: /@college\.edu$/ });
  });
});

describe('login', () => {
  it('logs in with correct credentials and issues a new session family', async () => {
    await register(h, 'login1');
    const res = await login(h, emailFor('login1'));
    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(emailFor('login1'));
    expect(refreshCookie(res)?.value).toHaveLength(43);
  });

  it('gives an identical 401 for a wrong password and for an unknown email', async () => {
    await register(h, 'login2');
    const wrong = await login(h, emailFor('login2'), WRONG_PASSWORD);
    const unknown = await login(h, emailFor('nobody'), WRONG_PASSWORD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toEqual(unknown.body.error);
    expect(wrong.body.error.details.reason).toBe('INVALID_CREDENTIALS');
    expect(refreshCookie(wrong)).toBeUndefined();
  });

  it('rejects an over-long password as invalid credentials (no bcrypt truncation)', async () => {
    await register(h, 'login3');
    expect((await login(h, emailFor('login3'), TEST_PASSWORD + 'x'.repeat(100))).status).toBe(401);
  });

  it('is case-insensitive on email', async () => {
    await register(h, 'login4');
    expect((await login(h, emailFor('login4').toUpperCase())).status).toBe(200);
  });

  it('NoSQL operator injection in credentials is rejected as a validation error', async () => {
    const res = await request(h.app)
      .post('/api/v1/auth/login')
      .send({ email: { $gt: '' }, password: { $gt: '' } });
    expect(res.status).toBe(400);
  });
});

describe('/me and role guards', () => {
  it('returns the current user for a valid token and 401 without one', async () => {
    const reg = await register(h, 'me1');
    const me = await request(h.app)
      .get('/api/v1/auth/me')
      .set('Authorization', authz(reg.body.data.accessToken));
    expect(me.status).toBe(200);
    expect(me.body.data.user.id).toBe(reg.body.data.user.id);
    expect((await request(h.app).get('/api/v1/auth/me')).status).toBe(401);
    expect(
      (
        await request(h.app)
          .get('/api/v1/auth/me')
          .set('Authorization', 'Bearer garbage.token.value')
      ).status,
    ).toBe(401);
  });

  it('a student gets 403 on every admin route; an unauthenticated caller gets 401', async () => {
    const reg = await register(h, 'guard1');
    const t = authz(reg.body.data.accessToken);
    const id = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    for (const [method, path] of [
      ['get', '/api/v1/admin/users'],
      ['post', '/api/v1/admin/staff'],
      ['patch', `/api/v1/admin/users/${id}/block`],
    ] as const) {
      expect(
        (await request(h.app)[method](path).set('Authorization', t).send({})).status,
        path,
      ).toBe(403);
      expect((await request(h.app)[method](path).send({})).status, path).toBe(401);
    }
  });

  it('spoofed identity headers do not grant privileges at the service either', async () => {
    const reg = await register(h, 'guard2');
    const res = await request(h.app)
      .get('/api/v1/admin/users')
      .set('Authorization', authz(reg.body.data.accessToken))
      .set('x-user-role', 'admin')
      .set('x-user-id', 'whoever');
    expect(res.status).toBe(403);
  });

  it('a staff member is not an admin', async () => {
    await insertUser('staffguard', 'staff', { outletId: 'main-canteen' });
    const t = (await login(h, emailFor('staffguard'))).body.data.accessToken as string;
    expect(
      (await request(h.app).get('/api/v1/admin/users').set('Authorization', authz(t))).status,
    ).toBe(403);
  });
});

describe('refresh token rotation', () => {
  it('rotates: a new cookie and access token each time, only hashes stored', async () => {
    const reg = await register(h, 'rot1');
    const c1 = refreshCookie(reg)!;
    const r1 = await request(h.app).post('/api/v1/auth/refresh').set('Cookie', asCookie(c1.value));
    expect(r1.status).toBe(200);
    const c2 = refreshCookie(r1)!;
    expect(c2.value).not.toBe(c1.value);
    expect(r1.body.data.accessToken).not.toBe(reg.body.data.accessToken);

    const rows = await SessionModel.find({ userId: reg.body.data.user.id }).lean();
    expect(rows).toHaveLength(2);
    const sha = (v: string) => createHash('sha256').update(v).digest('hex');
    expect(rows.map((r) => r.tokenHash).sort()).toEqual([sha(c1.value), sha(c2.value)].sort());
    expect(rows.every((r) => r.familyId === rows[0]!.familyId)).toBe(true);
    for (const row of rows) expect(JSON.stringify(row)).not.toContain(c1.value);
    expect(rows.find((r) => r.tokenHash === sha(c1.value))?.consumedAt).toBeTruthy();
    expect(rows.every((r) => r.purgeAt.getTime() > r.expiresAt.getTime())).toBe(true);
  });

  it('the chain keeps working across several rotations', async () => {
    let cookie = refreshCookie(await register(h, 'rot2'))!;
    for (let i = 0; i < 3; i++) {
      const res = await request(h.app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', asCookie(cookie.value));
      expect(res.status).toBe(200);
      cookie = refreshCookie(res)!;
    }
  });

  it('401 and a cleared cookie without a cookie, with garbage, and with an unknown token', async () => {
    for (const cookie of [undefined, asCookie('garbage'), asCookie('A'.repeat(43))]) {
      const req = request(h.app).post('/api/v1/auth/refresh');
      const res = await (cookie ? req.set('Cookie', cookie) : req);
      expect(res.status).toBe(401);
      expect(res.body.error.details.reason).toBe('INVALID_REFRESH_TOKEN');
      expect(refreshCookie(res)?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);
    }
  });

  it('401 REFRESH_EXPIRED for an expired token', async () => {
    const reg = await register(h, 'rot3');
    await SessionModel.updateMany(
      { userId: reg.body.data.user.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const res = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(refreshCookie(reg)!.value));
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('REFRESH_EXPIRED');
  });

  it('REUSE of an already-rotated token revokes the entire family (grace elapsed)', async () => {
    const strict = await makeHarness({ refreshReuseGraceSeconds: 0 });
    const reg = await register(strict, 'reuse1');
    const stolen = refreshCookie(reg)!;
    const rotated = await request(strict.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(stolen.value));
    expect(rotated.status).toBe(200);
    const legit = refreshCookie(rotated)!;

    await sleep(30);
    const replay = await request(strict.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(stolen.value));
    expect(replay.status).toBe(401);
    expect(replay.body.error.details.reason).toBe('TOKEN_REUSED');

    // The legitimate holder of the newest token is logged out too: the family is dead.
    const after = await request(strict.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(legit.value));
    expect(after.status).toBe(401);
    expect(after.body.error.details.reason).toBe('SESSION_REVOKED');
    const rows = await SessionModel.find({ userId: reg.body.data.user.id }).lean();
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
  });

  it('CONCURRENT refresh with the same token: exactly one winner, losers get 409 and the family survives', async () => {
    const reg = await register(h, 'conc1');
    const cookie = refreshCookie(reg)!;
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        request(h.app).post('/api/v1/auth/refresh').set('Cookie', asCookie(cookie.value)),
      ),
    );
    const ok = results.filter((r) => r.status === 200);
    const conflict = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(1);
    expect(conflict).toHaveLength(5);
    for (const c of conflict) {
      expect(c.body.error.details.reason).toBe('REFRESH_IN_PROGRESS');
      expect(refreshCookie(c)).toBeUndefined(); // must not clobber the winner's new cookie
    }
    // Exactly two sessions exist (original consumed + one successor): no duplicate successors.
    expect(await SessionModel.countDocuments({ userId: reg.body.data.user.id })).toBe(2);
    // The winner's cookie keeps the session alive.
    const next = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(refreshCookie(ok[0]!)!.value));
    expect(next.status).toBe(200);
  });

  it('rejects refresh from a disallowed browser Origin (CSRF) but allows the app origin and non-browser callers', async () => {
    const reg = await register(h, 'csrf1');
    const cookie = asCookie(refreshCookie(reg)!.value);
    const evil = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', 'http://evil.example');
    expect(evil.status).toBe(403);
    expect(evil.body.error.details.reason).toBe('ORIGIN_NOT_ALLOWED');
    const good = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .set('Origin', 'http://localhost:5173');
    expect(good.status).toBe(200); // the evil attempt did not consume the token
  });

  it('a blocked user cannot refresh and the family is revoked', async () => {
    const reg = await register(h, 'conc2');
    await UserModel.updateOne({ email: emailFor('conc2') }, { $set: { isBlocked: true } });
    const res = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(refreshCookie(reg)!.value));
    expect(res.status).toBe(403);
    expect(res.body.error.details.reason).toBe('ACCOUNT_BLOCKED');
    const rows = await SessionModel.find({ userId: reg.body.data.user.id }).lean();
    expect(rows.every((r) => r.revokedAt !== null)).toBe(true);
  });
});

describe('logout', () => {
  it('revokes the whole family, clears the cookie, and is idempotent', async () => {
    const reg = await register(h, 'out1');
    const c1 = refreshCookie(reg)!;
    const r = await request(h.app).post('/api/v1/auth/refresh').set('Cookie', asCookie(c1.value));
    const c2 = refreshCookie(r)!;

    const out = await request(h.app).post('/api/v1/auth/logout').set('Cookie', asCookie(c2.value));
    expect(out.status).toBe(200);
    expect(out.body.data.loggedOut).toBe(true);
    expect(refreshCookie(out)?.raw).toMatch(/Expires=Thu, 01 Jan 1970/);

    const after = await request(h.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(c2.value));
    expect(after.status).toBe(401);
    expect(
      (await request(h.app).post('/api/v1/auth/logout').set('Cookie', asCookie(c2.value))).status,
    ).toBe(200);
    expect((await request(h.app).post('/api/v1/auth/logout')).status).toBe(200);
  });

  it('only ends the caller session family, not the same user other devices', async () => {
    await register(h, 'out2');
    const a = refreshCookie(await login(h, emailFor('out2')))!;
    const b = refreshCookie(await login(h, emailFor('out2')))!;
    await request(h.app).post('/api/v1/auth/logout').set('Cookie', asCookie(a.value));
    expect(
      (await request(h.app).post('/api/v1/auth/refresh').set('Cookie', asCookie(b.value))).status,
    ).toBe(200);
  });
});

describe('admin: users, staff and blocking', () => {
  let adminToken: string;
  beforeAll(async () => {
    await insertUser('admin1', 'admin');
    adminToken = (await login(h, emailFor('admin1'))).body.data.accessToken as string;
  });

  it('creates staff bound to an outlet; staff then log in with the outlet claim', async () => {
    const res = await request(h.app)
      .post('/api/v1/admin/staff')
      .set('Authorization', authz(adminToken))
      .send({
        name: 'Kitchen One',
        email: emailFor('kitchen1'),
        password: TEST_PASSWORD,
        outletId: 'main-canteen',
      });
    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ role: 'staff', outletId: 'main-canteen' });
    const staffLogin = await login(h, emailFor('kitchen1'));
    const claims = await verifyAccessToken(staffLogin.body.data.accessToken, {
      publicKey: h.ctx.keys.accessPublic,
    });
    expect(claims).toMatchObject({ role: 'staff', outletId: 'main-canteen' });
  });

  it('staff creation validates input (outlet id, unknown keys, duplicates)', async () => {
    const post = (body: object) =>
      request(h.app).post('/api/v1/admin/staff').set('Authorization', authz(adminToken)).send(body);
    const ok = {
      name: 'Kitchen Two',
      email: emailFor('kitchen2'),
      password: TEST_PASSWORD,
      outletId: 'main-canteen',
    };
    expect((await post({ ...ok, outletId: '../x' })).status).toBe(400);
    expect((await post({ ...ok, role: 'admin' })).status).toBe(400);
    expect((await post({ ...ok, email: emailFor('kitchen1') })).status).toBe(409);
  });

  it('lists users with bounded pagination, a role filter and a stable order', async () => {
    const page1 = await request(h.app)
      .get('/api/v1/admin/users?limit=2&page=1')
      .set('Authorization', authz(adminToken));
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta).toMatchObject({ page: 1, limit: 2 });
    expect(page1.body.meta.total).toBeGreaterThan(2);
    expect(JSON.stringify(page1.body)).not.toMatch(/passwordHash|\$2[aby]\$/);

    const page2 = await request(h.app)
      .get('/api/v1/admin/users?limit=2&page=2')
      .set('Authorization', authz(adminToken));
    const ids = [...page1.body.data, ...page2.body.data].map((u: { id: string }) => u.id);
    expect(new Set(ids).size).toBe(ids.length);

    const staff = await request(h.app)
      .get('/api/v1/admin/users?role=staff&limit=100')
      .set('Authorization', authz(adminToken));
    expect(staff.body.data.every((u: { role: string }) => u.role === 'staff')).toBe(true);

    expect(
      (
        await request(h.app)
          .get('/api/v1/admin/users?limit=101')
          .set('Authorization', authz(adminToken))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(h.app)
          .get('/api/v1/admin/users?role=owner')
          .set('Authorization', authz(adminToken))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(h.app)
          .get('/api/v1/admin/users?$where=1')
          .set('Authorization', authz(adminToken))
      ).status,
    ).toBe(400);
  });

  it('treats the search text literally: regex metacharacters do not match everything', async () => {
    const all = await request(h.app)
      .get('/api/v1/admin/users?limit=100')
      .set('Authorization', authz(adminToken));
    const dotStar = await request(h.app)
      .get('/api/v1/admin/users?q=.*')
      .set('Authorization', authz(adminToken));
    expect(dotStar.status).toBe(200);
    expect(dotStar.body.meta.total).toBeLessThan(all.body.meta.total);
    const byEmail = await request(h.app)
      .get(`/api/v1/admin/users?q=${encodeURIComponent(emailFor('kitchen1'))}`)
      .set('Authorization', authz(adminToken));
    expect(byEmail.body.meta.total).toBe(1);
  });

  it('blocking: bumps tokenVersion, revokes sessions, and locks the user out everywhere', async () => {
    const reg = await register(h, 'victim1');
    const userId = reg.body.data.user.id as string;
    const studentToken = reg.body.data.accessToken as string;
    const cookie = refreshCookie(reg)!;
    expect(
      (await request(h.app).get('/api/v1/auth/me').set('Authorization', authz(studentToken)))
        .status,
    ).toBe(200);

    const blockRes = await request(h.app)
      .patch(`/api/v1/admin/users/${userId}/block`)
      .set('Authorization', authz(adminToken))
      .send({ blocked: true });
    expect(blockRes.status).toBe(200);
    expect(blockRes.body.data.user.isBlocked).toBe(true);

    const doc = await UserModel.findById(userId).lean();
    expect(doc?.tokenVersion).toBe(1);
    expect(await SessionModel.countDocuments({ userId, revokedAt: null })).toBe(0);

    const me = await request(h.app)
      .get('/api/v1/auth/me')
      .set('Authorization', authz(studentToken));
    expect(me.status).toBe(403);
    expect(me.body.error.details.reason).toBe('ACCOUNT_BLOCKED');
    expect(
      (await request(h.app).post('/api/v1/auth/refresh').set('Cookie', asCookie(cookie.value)))
        .status,
    ).toBe(401);
    const relogin = await login(h, emailFor('victim1'));
    expect(relogin.status).toBe(403);
    expect(relogin.body.error.details.reason).toBe('ACCOUNT_BLOCKED');
    // Wrong password for a blocked account is still a plain 401: blocked status is not leaked.
    expect((await login(h, emailFor('victim1'), WRONG_PASSWORD)).status).toBe(401);
  });

  it('unblocking restores login but never resurrects old tokens (tokenVersion changed)', async () => {
    const reg = await register(h, 'victim2');
    const userId = reg.body.data.user.id as string;
    const oldToken = reg.body.data.accessToken as string;
    const patch = (blocked: boolean) =>
      request(h.app)
        .patch(`/api/v1/admin/users/${userId}/block`)
        .set('Authorization', authz(adminToken))
        .send({ blocked });
    await patch(true);
    await patch(false);
    expect((await UserModel.findById(userId).lean())?.tokenVersion).toBe(2);
    const stale = await request(h.app).get('/api/v1/auth/me').set('Authorization', authz(oldToken));
    expect(stale.status).toBe(401);
    expect(stale.body.error.details.reason).toBe('TOKEN_REVOKED');
    expect((await login(h, emailFor('victim2'))).status).toBe(200);
  });

  it('block guards: not yourself, not admins, valid id, existing user, boolean body', async () => {
    const adminId = (await UserModel.findOne({ email: emailFor('admin1') }).lean())!._id.toString();
    const other = await insertUser('admin2', 'admin');
    const patch = (id: string, body: object) =>
      request(h.app)
        .patch(`/api/v1/admin/users/${id}/block`)
        .set('Authorization', authz(adminToken))
        .send(body);
    expect((await patch(adminId, { blocked: true })).body.error.details.reason).toBe(
      'CANNOT_BLOCK_SELF',
    );
    expect((await patch(other.id, { blocked: true })).body.error.details.reason).toBe(
      'CANNOT_BLOCK_ADMIN',
    );
    expect((await patch('not-an-id', { blocked: true })).status).toBe(400);
    expect((await patch('bbbbbbbbbbbbbbbbbbbbbbbb', { blocked: true })).status).toBe(404);
    expect((await patch(other.id, { blocked: 'yes' })).status).toBe(400);
    expect((await UserModel.findById(adminId).lean())?.isBlocked).toBe(false);
  });

  it('a blocked admin cannot keep using an old token on admin routes', async () => {
    const tmp = await insertUser('admin3', 'admin');
    const t = (await login(h, tmp.email)).body.data.accessToken as string;
    expect(
      (await request(h.app).get('/api/v1/admin/users').set('Authorization', authz(t))).status,
    ).toBe(200);
    await UserModel.updateOne({ _id: tmp.id }, { $set: { isBlocked: true } });
    expect(
      (await request(h.app).get('/api/v1/admin/users').set('Authorization', authz(t))).status,
    ).toBe(403);
  });

  it('a demoted admin loses access immediately (tokenVersion check on the owner)', async () => {
    const tmp = await insertUser('admin4', 'admin');
    const t = (await login(h, tmp.email)).body.data.accessToken as string;
    await UserModel.updateOne(
      { _id: tmp.id },
      { $set: { role: 'student' }, $inc: { tokenVersion: 1 } },
    );
    // The token still says "admin", but tokenVersion no longer matches: revoked.
    const res = await request(h.app).get('/api/v1/admin/users').set('Authorization', authz(t));
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('TOKEN_REVOKED');
  });
});

describe('internal status endpoint', () => {
  it('rejects missing, forged and wrong-audience service tokens; accepts the gateway', async () => {
    const u = await insertUser('internal1', 'staff', { outletId: 'main-canteen' });
    const url = `/internal/users/${u.id}/status`;
    expect((await request(h.app).get(url)).status).toBe(401);
    expect((await request(h.app).get(url).set('x-service-token', 'junk')).status).toBe(403);
    expect(
      (
        await request(h.app)
          .get(url)
          .set('x-service-token', await h.serviceToken('catalog-service'))
      ).status,
    ).toBe(403);
    const userToken = (await login(h, u.email)).body.data.accessToken as string;
    expect((await request(h.app).get(url).set('x-service-token', userToken)).status).toBe(403);
    expect((await request(h.app).get(url).set('Authorization', authz(userToken))).status).toBe(401);

    const ok = await request(h.app)
      .get(url)
      .set('x-service-token', await h.serviceToken());
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual({
      userId: u.id,
      role: 'staff',
      outletId: 'main-canteen',
      isBlocked: false,
      tokenVersion: 0,
    });
    expect(JSON.stringify(ok.body)).not.toMatch(/passwordHash/);
  });

  it('404 for an unknown user and 400 for a malformed id', async () => {
    const t = await h.serviceToken();
    expect(
      (
        await request(h.app)
          .get('/internal/users/bbbbbbbbbbbbbbbbbbbbbbbb/status')
          .set('x-service-token', t)
      ).status,
    ).toBe(404);
    expect(
      (await request(h.app).get('/internal/users/zzz/status').set('x-service-token', t)).status,
    ).toBe(400);
  });
});

describe('secrets never reach the logs', () => {
  it('passwords, access tokens, refresh tokens and cookies are absent from log output', async () => {
    const quiet = await makeHarness();
    const secretPw = randomPassword();
    const wrongPw = randomPassword();
    const reg = await request(quiet.app)
      .post('/api/v1/auth/register')
      .send({ name: 'Log Probe', email: emailFor('logs1'), password: secretPw });
    const cookie = refreshCookie(reg)!;
    const loginRes = await request(quiet.app)
      .post('/api/v1/auth/login')
      .send({ email: emailFor('logs1'), password: secretPw });
    const rotated = await request(quiet.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie(cookie.value));
    await request(quiet.app)
      .post('/api/v1/auth/login')
      .send({ email: emailFor('logs1'), password: wrongPw });
    await request(quiet.app)
      .post('/api/v1/auth/refresh')
      .set('Cookie', asCookie('A'.repeat(43)));

    const logs = quiet.logs();
    expect(logs.length).toBeGreaterThan(0); // request logging is on, so the absence below means something
    for (const secret of [
      secretPw,
      wrongPw,
      cookie.value,
      refreshCookie(loginRes)!.value,
      refreshCookie(rotated)!.value,
      reg.body.data.accessToken,
      loginRes.body.data.accessToken,
      rotated.body.data.accessToken,
    ]) {
      expect(logs).not.toContain(secret);
    }
    expect(logs).not.toMatch(/\$2[aby]\$/);
  });
});

describe('access token expiry', () => {
  it('rejects an access token past its lifetime on /me', async () => {
    const short = await makeHarness({ accessTtlSeconds: 1 });
    const reg = await register(short, 'ttl1');
    await sleep(2200);
    const res = await request(short.app)
      .get('/api/v1/auth/me')
      .set('Authorization', authz(reg.body.data.accessToken));
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('TOKEN_EXPIRED');
    const key = await importPublicKey(short.accessPublicPem);
    await expect(
      verifyAccessToken(reg.body.data.accessToken, { publicKey: key }),
    ).rejects.toMatchObject({ reason: 'expired' });
  });
});
