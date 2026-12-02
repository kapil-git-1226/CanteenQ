import {
  loadCallerPublicKeys,
  loadPrivateKeyFile,
  loadPublicKeyFile,
  type PrivateKey,
  type PublicKey,
} from '@canteenq/http-common';
import type { Env } from './env.js';

export interface AuthConfig {
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
  refreshTtlDays: number;
  refreshReuseGraceSeconds: number;
  bcryptCost: number;
  cookieSecure: boolean;
  allowedEmailDomain: string | undefined;
  clientOrigins: string[];
  /** This service's name, used as the audience of internal service tokens. */
  serviceName: string;
}

export interface AuthKeys {
  accessPrivate: PrivateKey;
  accessPublic: PublicKey;
  /** Public keys of services allowed to call `/internal/*`, keyed by service name. */
  callerKeys: ReadonlyMap<string, PublicKey>;
}

export interface AuthContext {
  config: AuthConfig;
  keys: AuthKeys;
}

export function buildAuthConfig(env: Env, serviceName: string): AuthConfig {
  return {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    accessTtlSeconds: env.ACCESS_TOKEN_TTL_SECONDS,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
    refreshReuseGraceSeconds: env.REFRESH_REUSE_GRACE_SECONDS,
    bcryptCost: env.BCRYPT_COST,
    cookieSecure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    allowedEmailDomain: env.ALLOWED_EMAIL_DOMAIN,
    clientOrigins: [env.CLIENT_ORIGIN],
    serviceName,
  };
}

/** Load the access-token keypair and the allowlisted callers' public keys from disk. */
export async function loadAuthKeys(env: Env): Promise<AuthKeys> {
  return {
    accessPrivate: await loadPrivateKeyFile(env.JWT_PRIVATE_KEY_PATH),
    accessPublic: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
    callerKeys: await loadCallerPublicKeys(env.SERVICE_PUBLIC_KEYS_DIR),
  };
}
