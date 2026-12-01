import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { Writable } from 'node:stream';
import { SERVICE_SCOPES, REFRESH_COOKIE_NAME } from '@canteenq/contracts';
import {
  importPrivateKey,
  importPublicKey,
  signServiceToken,
  type PublicKey,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import mongoose from 'mongoose';
import type { Response } from 'supertest';
import { buildApp } from '../../../services/auth-service/src/app.js';
import type { AuthConfig, AuthContext } from '../../../services/auth-service/src/config/context.js';
import { ensureIndexes } from '../../../services/auth-service/src/db/indexes.js';
import { SessionModel } from '../../../services/auth-service/src/models/session.model.js';
import { UserModel } from '../../../services/auth-service/src/models/user.model.js';
import { PasswordService } from '../../../services/auth-service/src/services/password.service.js';
import { mongoUri, runId } from './env.js';

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();

/** Generated per run so no password literal lives in the repository (secret scanners, hygiene). */
export const randomPassword = (): string => `Tp${randomBytes(9).toString('hex')}9a`;
export const TEST_PASSWORD = randomPassword();
export const WRONG_PASSWORD = randomPassword();
export const run = runId();
export const emailFor = (label: string) => `it${run}.${label}@test.local`;

export const baseConfig: AuthConfig = {
  issuer: 'canteenq-auth',
  audience: 'canteenq-api',
  accessTtlSeconds: 900,
  refreshTtlDays: 7,
  refreshReuseGraceSeconds: 10,
  bcryptCost: 4,
  cookieSecure: false,
  allowedEmailDomain: undefined,
  clientOrigins: ['http://localhost:5173'],
  serviceName: 'auth-service',
};

export async function connectAuthDb(): Promise<void> {
  await mongoose.connect(mongoUri('auth'), { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  await ensureIndexes();
}

export async function cleanupAuthDb(): Promise<void> {
  const users = await UserModel.find({ email: new RegExp(`^it${run}\\.`) }, { _id: 1 }).lean();
  const ids = users.map((u) => u._id);
  await SessionModel.deleteMany({ userId: { $in: ids } });
  await UserModel.deleteMany({ _id: { $in: ids } });
  await mongoose.disconnect();
}

export interface Harness {
  app: ReturnType<typeof buildApp>;
  ctx: AuthContext;
  logs: () => string;
  accessPublicPem: string;
  /** Service-token signer standing in for the gateway (its public key is allowlisted). */
  serviceToken: (audience?: string) => Promise<string>;
  gatewayPublicPem: string;
  gatewayPrivatePem: string;
}

export async function makeHarness(over: Partial<AuthConfig> = {}): Promise<Harness> {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const gateway = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const chunks: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  const logger = createLogger({ service: 'auth-service', level: 'debug', destination });
  const callerKeys = new Map<string, PublicKey>([
    ['api-gateway', await importPublicKey(pem(gateway.publicKey, 'spki'))],
  ]);
  const ctx: AuthContext = {
    config: { ...baseConfig, ...over },
    keys: {
      accessPrivate: await importPrivateKey(pem(access.privateKey, 'pkcs8')),
      accessPublic: await importPublicKey(pem(access.publicKey, 'spki')),
      callerKeys,
    },
  };
  const gwPriv = await importPrivateKey(pem(gateway.privateKey, 'pkcs8'));
  return {
    app: buildApp({ logger, checks: [], ctx }),
    ctx,
    logs: () => chunks.join(''),
    accessPublicPem: pem(access.publicKey, 'spki'),
    gatewayPublicPem: pem(gateway.publicKey, 'spki'),
    gatewayPrivatePem: pem(gateway.privateKey, 'pkcs8'),
    serviceToken: (audience = 'auth-service') =>
      signServiceToken(
        { issuer: 'api-gateway', privateKey: gwPriv },
        audience,
        SERVICE_SCOPES.authUserStatus,
      ),
  };
}

export async function insertUser(
  label: string,
  role: 'student' | 'staff' | 'admin',
  extra: { outletId?: string } = {},
): Promise<{ id: string; email: string }> {
  const email = emailFor(label);
  const doc = await UserModel.create({
    name: `Test ${label}`,
    email,
    passwordHash: await new PasswordService(4).hash(TEST_PASSWORD),
    role,
    outletId: extra.outletId ?? null,
  });
  return { id: doc._id.toString(), email };
}

export interface RefreshCookie {
  value: string;
  raw: string;
}

/** Extract the refresh cookie set by a response (undefined when absent). */
export function refreshCookie(res: Pick<Response, 'headers'>): RefreshCookie | undefined {
  const list = (res.headers['set-cookie'] ?? []) as unknown as string[];
  const raw = list.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
  if (!raw) return undefined;
  const value = raw.slice(REFRESH_COOKIE_NAME.length + 1).split(';')[0] ?? '';
  return { value, raw };
}

export const asCookie = (value: string) => `${REFRESH_COOKIE_NAME}=${value}`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
