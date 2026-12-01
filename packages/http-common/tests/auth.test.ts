import { generateKeyPairSync } from 'node:crypto';
import { SERVICE_SCOPES } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import express from 'express';
import { SignJWT } from 'jose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  AuthTokenError,
  authenticate,
  canAccessOutlet,
  createAccessTokenVerifier,
  createBaseApp,
  finalizeApp,
  getAuth,
  importPrivateKey,
  importPublicKey,
  requireOutletAccess,
  requireRole,
  requireServiceAuth,
  signAccessToken,
  signServiceToken,
  verifyAccessToken,
  verifyServiceToken,
  type PublicKey,
} from '../src/index.js';

function keypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

const access = keypair();
const other = keypair();
const claims = { sub: 'u1', role: 'student' as const, tv: 3 };

async function signer(pair = access) {
  return { privateKey: await importPrivateKey(pair.privatePem) };
}
async function pub(pair = access) {
  return importPublicKey(pair.publicPem);
}

describe('access tokens', () => {
  it('round-trips claims', async () => {
    const { token, expiresIn } = await signAccessToken(await signer(), {
      ...claims,
      outletId: 'o1',
    });
    expect(expiresIn).toBe(900);
    const out = await verifyAccessToken(token, { publicKey: await pub() });
    expect(out).toMatchObject({ sub: 'u1', role: 'student', tv: 3, outletId: 'o1' });
    expect(out.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(900);
  });

  it('rejects an expired token with reason "expired"', async () => {
    const past = new Date(Date.now() - 20 * 60 * 1000);
    const { token } = await signAccessToken(await signer(), claims, past);
    await expect(verifyAccessToken(token, { publicKey: await pub() })).rejects.toMatchObject({
      reason: 'expired',
    });
  });

  it('rejects a token signed by a different key', async () => {
    const { token } = await signAccessToken(await signer(other), claims);
    await expect(verifyAccessToken(token, { publicKey: await pub() })).rejects.toBeInstanceOf(
      AuthTokenError,
    );
  });

  it('rejects wrong audience and wrong issuer', async () => {
    const s = await signer();
    const badAud = await signAccessToken({ ...s, audience: 'someone-else' }, claims);
    const badIss = await signAccessToken({ ...s, issuer: 'evil' }, claims);
    const publicKey = await pub();
    await expect(verifyAccessToken(badAud.token, { publicKey })).rejects.toMatchObject({
      reason: 'invalid',
    });
    await expect(verifyAccessToken(badIss.token, { publicKey })).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('rejects a tampered payload', async () => {
    const { token } = await signAccessToken(await signer(), claims);
    const [h, , s] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        sub: 'u1',
        role: 'admin',
        tv: 3,
        iss: 'canteenq-auth',
        aud: 'canteenq-api',
        exp: 9999999999,
        iat: 1,
        jti: 'x',
      }),
    ).toString('base64url');
    await expect(
      verifyAccessToken(`${h}.${forged}.${s}`, { publicKey: await pub() }),
    ).rejects.toBeInstanceOf(AuthTokenError);
  });

  it('rejects alg=none and HS256 downgrade tokens', async () => {
    const none = [
      Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
      Buffer.from(
        JSON.stringify({
          sub: 'u1',
          role: 'admin',
          tv: 0,
          iss: 'canteenq-auth',
          aud: 'canteenq-api',
          exp: 9999999999,
          iat: 1,
          jti: 'x',
        }),
      ).toString('base64url'),
      '',
    ].join('.');
    const hs = await new SignJWT({ role: 'admin', tv: 0 })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u1')
      .setIssuer('canteenq-auth')
      .setAudience('canteenq-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti('j')
      .sign(new TextEncoder().encode(access.publicPem));
    const publicKey = await pub();
    await expect(verifyAccessToken(none, { publicKey })).rejects.toBeInstanceOf(AuthTokenError);
    await expect(verifyAccessToken(hs, { publicKey })).rejects.toBeInstanceOf(AuthTokenError);
  });

  it('rejects garbage and an unknown role claim', async () => {
    const publicKey = await pub();
    await expect(verifyAccessToken('not.a.jwt', { publicKey })).rejects.toBeInstanceOf(
      AuthTokenError,
    );
    const s = await signer();
    const { token } = await signAccessToken(s, { ...claims, role: 'owner' as never });
    await expect(verifyAccessToken(token, { publicKey })).rejects.toBeInstanceOf(AuthTokenError);
  });
});

describe('service tokens', () => {
  const gw = keypair();
  async function setup() {
    const callerKeys = new Map<string, PublicKey>([
      ['api-gateway', await importPublicKey(gw.publicPem)],
    ]);
    return { callerKeys, audience: 'auth-service' };
  }
  const signerFor = async (pair = gw, issuer = 'api-gateway') => ({
    issuer,
    privateKey: await importPrivateKey(pair.privatePem),
  });

  it('accepts a valid scoped token and returns the caller', async () => {
    const t = await signServiceToken(
      await signerFor(),
      'auth-service',
      SERVICE_SCOPES.authUserStatus,
    );
    await expect(verifyServiceToken(t, SERVICE_SCOPES.authUserStatus, await setup())).resolves.toBe(
      'api-gateway',
    );
  });

  it('rejects other audiences, unknown callers, forged keys and expired tokens', async () => {
    const opts = await setup();
    const wrongAud = await signServiceToken(
      await signerFor(),
      'catalog-service',
      SERVICE_SCOPES.authUserStatus,
    );
    const unknown = await signServiceToken(
      await signerFor(gw, 'rogue-service'),
      'auth-service',
      SERVICE_SCOPES.authUserStatus,
    );
    const forged = await signServiceToken(
      await signerFor(other),
      'auth-service',
      SERVICE_SCOPES.authUserStatus,
    );
    const expired = await signServiceToken(
      await signerFor(),
      'auth-service',
      SERVICE_SCOPES.authUserStatus,
      new Date(Date.now() - 10 * 60 * 1000),
    );
    for (const t of [wrongAud, unknown, forged, expired]) {
      await expect(verifyServiceToken(t, SERVICE_SCOPES.authUserStatus, opts)).rejects.toThrow();
    }
  });

  it('a user access token is not a service token', async () => {
    const { token } = await signAccessToken(await signer(), claims);
    await expect(
      verifyServiceToken(token, SERVICE_SCOPES.authUserStatus, await setup()),
    ).rejects.toThrow();
  });
});

describe('guards', () => {
  const logger = createLogger({ service: 't', level: 'silent' });

  async function app() {
    const verify = createAccessTokenVerifier({ publicKey: await pub() });
    const a = createBaseApp({ service: 't', logger });
    a.get('/me', authenticate(verify), (_req, res) => {
      res.json({ sub: getAuth(res).sub });
    });
    a.get('/admin', authenticate(verify), requireRole('admin'), (_req, res) => {
      res.json({ ok: true });
    });
    a.get(
      '/outlets/:id',
      authenticate(verify),
      requireOutletAccess((req) => req.params['id'] as string),
      (_req, res) => {
        res.json({ ok: true });
      },
    );
    const callerKeys = new Map<string, PublicKey>([['api-gateway', await pub(other)]]);
    a.get(
      '/internal/x',
      requireServiceAuth(SERVICE_SCOPES.authUserStatus, { callerKeys, audience: 'svc' }),
      (_req, res) => {
        res.json({ caller: res.locals['caller'] });
      },
    );
    return finalizeApp(a);
  }
  const bearer = async (c: {
    sub: string;
    role: 'student' | 'staff' | 'admin';
    tv: number;
    outletId?: string;
  }) => `Bearer ${(await signAccessToken(await signer(), c)).token}`;

  it('401 without a token, with a malformed header, and with an invalid token', async () => {
    const a = await app();
    expect((await request(a).get('/me')).status).toBe(401);
    const bad = await request(a).get('/me').set('Authorization', 'Basic abc');
    expect(bad.status).toBe(401);
    expect(bad.body.error.details.reason).toBe('MALFORMED_TOKEN');
    const inv = await request(a).get('/me').set('Authorization', 'Bearer abc.def.ghi');
    expect(inv.status).toBe(401);
    expect(inv.body.error.details.reason).toBe('INVALID_TOKEN');
  });

  it('401 with reason TOKEN_EXPIRED for expired tokens', async () => {
    const past = new Date(Date.now() - 20 * 60 * 1000);
    const { token } = await signAccessToken(await signer(), claims, past);
    const res = await request(await app())
      .get('/me')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.details.reason).toBe('TOKEN_EXPIRED');
  });

  it('403 when the role is insufficient and 200 when it matches', async () => {
    const a = await app();
    expect(
      (
        await request(a)
          .get('/admin')
          .set('Authorization', await bearer(claims))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(a)
          .get('/admin')
          .set('Authorization', await bearer({ ...claims, role: 'admin' }))
      ).status,
    ).toBe(200);
  });

  it('ignores spoofed identity headers: they never grant a role', async () => {
    const res = await request(await app())
      .get('/admin')
      .set('Authorization', await bearer(claims))
      .set('x-user-role', 'admin')
      .set('x-user-id', 'someone-else');
    expect(res.status).toBe(403);
  });

  it('staff are scoped to their own outlet, admins see all, students none', async () => {
    const a = await app();
    const staff = await bearer({ ...claims, role: 'staff', outletId: 'o1' });
    expect((await request(a).get('/outlets/o1').set('Authorization', staff)).status).toBe(200);
    expect((await request(a).get('/outlets/o2').set('Authorization', staff)).status).toBe(403);
    expect(
      (
        await request(a)
          .get('/outlets/o2')
          .set('Authorization', await bearer({ ...claims, role: 'admin' }))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(a)
          .get('/outlets/o1')
          .set('Authorization', await bearer(claims))
      ).status,
    ).toBe(403);
  });

  it('canAccessOutlet fails closed for staff without an outlet', () => {
    expect(canAccessOutlet({ role: 'staff', outletId: undefined }, 'o1')).toBe(false);
  });

  it('internal routes need a valid service token', async () => {
    const a = await app();
    expect((await request(a).get('/internal/x')).status).toBe(401);
    expect((await request(a).get('/internal/x').set('x-service-token', 'junk')).status).toBe(403);
    const t = await signServiceToken(
      { issuer: 'api-gateway', privateKey: await importPrivateKey(other.privatePem) },
      'svc',
      SERVICE_SCOPES.authUserStatus,
    );
    const ok = await request(a).get('/internal/x').set('x-service-token', t);
    expect(ok.status).toBe(200);
    expect(ok.body.caller).toBe('api-gateway');
  });

  it('can create an app without a JSON body parser (gateway mode)', async () => {
    const a = createBaseApp({ service: 't', logger, parseJson: false });
    a.post('/raw', express.raw({ type: '*/*' }), (req, res) => {
      res.json({ bytes: (req.body as Buffer).length });
    });
    const res = await request(finalizeApp(a))
      .post('/raw')
      .set('content-type', 'application/json')
      .send('{"a":1}');
    expect(res.body.bytes).toBe(7);
  });
});
