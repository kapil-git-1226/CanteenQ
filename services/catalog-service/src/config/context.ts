import { loadCallerPublicKeys, loadPublicKeyFile, type PublicKey } from '@canteenq/http-common';
import type { Env } from './env.js';

export interface CatalogConfig {
  issuer: string;
  audience: string;
  /** This service's name, used as the audience of internal service tokens addressed to it. */
  serviceName: string;
  reservationExpiryIntervalMs: number;
  reservationExpiryBatchSize: number;
  outboxRelayIntervalMs: number;
}

export interface CatalogKeys {
  /** Shared access-token public key (signed by auth-service), used to verify bearer tokens. */
  accessPublic: PublicKey;
  /** Public keys of services allowed to call `/internal/*`, keyed by service name. */
  callerKeys: ReadonlyMap<string, PublicKey>;
}

export interface CatalogContext {
  config: CatalogConfig;
  keys: CatalogKeys;
}

export function buildCatalogConfig(env: Env, serviceName: string): CatalogConfig {
  return {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    serviceName,
    reservationExpiryIntervalMs: env.RESERVATION_EXPIRY_INTERVAL_MS,
    reservationExpiryBatchSize: env.RESERVATION_EXPIRY_BATCH_SIZE,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
  };
}

export async function loadCatalogKeys(env: Env): Promise<CatalogKeys> {
  return {
    accessPublic: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
    callerKeys: await loadCallerPublicKeys(env.SERVICE_PUBLIC_KEYS_DIR),
  };
}
