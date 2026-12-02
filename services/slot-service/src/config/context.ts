import {
  loadCallerPublicKeys,
  loadPrivateKeyFile,
  loadPublicKeyFile,
  type PublicKey,
} from '@canteenq/http-common';
import { CatalogClient, type OutletSource } from '../services/outlet-projection.service.js';
import type { Env } from './env.js';
import { SERVICE_NAME } from './logger.js';

export interface SlotConfig {
  issuer: string;
  audience: string;
  /** This service's name, used as the audience of internal service tokens addressed to it. */
  serviceName: string;
  reservationExpiryIntervalMs: number;
  reservationExpiryBatchSize: number;
  outboxRelayIntervalMs: number;
  slotGenerationIntervalMs: number;
  slotGenerationDays: number;
}

export interface SlotKeys {
  /** Access-token public key (signed by auth-service), used to verify bearer tokens. */
  accessPublic: PublicKey;
  /** Public keys of services allowed to call `/internal/*`, keyed by service name. */
  callerKeys: ReadonlyMap<string, PublicKey>;
}

export interface SlotContext {
  config: SlotConfig;
  keys: SlotKeys;
  /** Source of outlet snapshots; the catalog in production, a fake in tests. */
  outlets: OutletSource;
}

export function buildSlotConfig(env: Env, serviceName: string = SERVICE_NAME): SlotConfig {
  return {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    serviceName,
    reservationExpiryIntervalMs: env.RESERVATION_EXPIRY_INTERVAL_MS,
    reservationExpiryBatchSize: env.RESERVATION_EXPIRY_BATCH_SIZE,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    slotGenerationIntervalMs: env.SLOT_GENERATION_INTERVAL_MS,
    slotGenerationDays: env.SLOT_GENERATION_DAYS,
  };
}

export async function loadSlotContext(env: Env): Promise<SlotContext> {
  return {
    config: buildSlotConfig(env),
    keys: {
      accessPublic: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
      callerKeys: await loadCallerPublicKeys(env.SERVICE_PUBLIC_KEYS_DIR),
    },
    outlets: new CatalogClient({
      catalogUrl: env.CATALOG_URL,
      privateKey: await loadPrivateKeyFile(env.SERVICE_PRIVATE_KEY_PATH),
      issuer: SERVICE_NAME,
    }),
  };
}
