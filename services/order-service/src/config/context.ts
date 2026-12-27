import {
  loadCallerPublicKeys,
  loadPrivateKeyFile,
  loadPublicKeyFile,
  type PublicKey,
} from '@canteenq/http-common';
import { SlotClient, type SlotSource } from '../services/slot-client.js';
import type { Env } from './env.js';
import { SERVICE_NAME } from './logger.js';

export interface OrderConfig {
  issuer: string;
  audience: string;
  serviceName: string;
  pickupCodeSecret: string;
  outboxRelayIntervalMs: number;
  checkoutDeadlineMs: number;
  checkoutMinRemainingMs: number;
  sagaStepTimeoutMs: number;
  sagaMaxAttempts: number;
  sagaPollIntervalMs: number;
  sagaBatchSize: number;
  outboxMaxPending: number;
  outboxMaxAgeMs: number;
  sagaStaleMs: number;
  sagaWatchdogIntervalMs: number;
  noShowGraceMs: number;
  noShowIntervalMs: number;
}

export interface OrderKeys {
  /** Access-token public key (signed by auth-service), used to verify bearer tokens. */
  accessPublic: PublicKey;
  /** Public keys of services allowed to call `/internal/*`, keyed by service name. */
  callerKeys?: ReadonlyMap<string, PublicKey>;
}

export interface OrderContext {
  config: OrderConfig;
  keys: OrderKeys;
  /** Source of slot snapshots; the slot service in production, a fake in tests. */
  slots: SlotSource;
  pickupForecast?: { catalogUrl: string; slotUrl: string; workers: number };
}

export function buildOrderConfig(env: Env, serviceName: string = SERVICE_NAME): OrderConfig {
  return {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    serviceName,
    pickupCodeSecret: env.PICKUP_CODE_SECRET,
    outboxRelayIntervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
    checkoutDeadlineMs: env.CHECKOUT_DEADLINE_MS,
    checkoutMinRemainingMs: env.CHECKOUT_MIN_REMAINING_MS,
    sagaStepTimeoutMs: env.SAGA_STEP_TIMEOUT_MS,
    sagaMaxAttempts: env.SAGA_MAX_ATTEMPTS,
    sagaPollIntervalMs: env.SAGA_POLL_INTERVAL_MS,
    sagaBatchSize: env.SAGA_BATCH_SIZE,
    outboxMaxPending: env.OUTBOX_MAX_PENDING,
    outboxMaxAgeMs: env.OUTBOX_MAX_AGE_MS,
    sagaStaleMs: env.SAGA_STALE_MS,
    sagaWatchdogIntervalMs: env.SAGA_WATCHDOG_INTERVAL_MS,
    noShowGraceMs: env.NO_SHOW_GRACE_MS,
    noShowIntervalMs: env.NO_SHOW_INTERVAL_MS,
  };
}

export async function loadOrderContext(env: Env): Promise<OrderContext> {
  return {
    config: buildOrderConfig(env),
    keys: {
      accessPublic: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
      callerKeys: env.SERVICE_PUBLIC_KEYS_DIR
        ? await loadCallerPublicKeys(env.SERVICE_PUBLIC_KEYS_DIR)
        : new Map(),
    },
    slots: new SlotClient({
      slotUrl: env.SLOT_URL,
      privateKey: await loadPrivateKeyFile(env.SERVICE_PRIVATE_KEY_PATH),
      issuer: SERVICE_NAME,
    }),
    ...(env.CATALOG_URL
      ? {
          pickupForecast: {
            catalogUrl: env.CATALOG_URL,
            slotUrl: env.SLOT_URL,
            workers: env.PICKUP_KITCHEN_WORKERS,
          },
        }
      : {}),
  };
}
