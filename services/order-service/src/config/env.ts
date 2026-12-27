import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  MONGODB_URI: z.string().startsWith('mongodb'),
  RABBITMQ_URL: z.string().startsWith('amqp'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
  JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
  /** This service's own key, used to sign internal calls to the slot service. */
  SERVICE_PRIVATE_KEY_PATH: z.string().min(1),
  SLOT_URL: z.url(),
  CATALOG_URL: z.url().optional(),
  PICKUP_KITCHEN_WORKERS: z.coerce.number().int().min(1).max(32).default(3),
  /** Directory of `<service-name>.pem` public keys of services allowed to call `/internal/*`. */
  SERVICE_PUBLIC_KEYS_DIR: z.string().min(1).optional(),
  /** Secret from which each order's pickup code is derived. Never logged, never in events. */
  PICKUP_CODE_SECRET: z.string().min(32),
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(500),
  /**
   * Backlog admission (planning.md section 6): while the broker is unreachable, checkouts are still
   * accepted as pending only until this many events, or events this old, are waiting to be sent.
   */
  OUTBOX_MAX_PENDING: z.coerce.number().int().min(1).max(1_000_000).default(2_000),
  OUTBOX_MAX_AGE_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(120_000),
  /** A saga still active this long after it started is reported as stale (deadline is 10 min). */
  SAGA_STALE_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(900_000),
  SAGA_WATCHDOG_INTERVAL_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  /** A READY order is a no-show this long after its pickup window ended (planning.md: 15 min). */
  NO_SHOW_GRACE_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(900_000),
  NO_SHOW_INTERVAL_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  /** Longest a checkout may take before its holds are released (planning.md section 5: 10 min). */
  CHECKOUT_DEADLINE_MS: z.coerce.number().int().min(10_000).max(3_600_000).default(600_000),
  /** A checkout needs at least this long before the slot closes, or it is refused up front. */
  CHECKOUT_MIN_REMAINING_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
  /** How long a saga waits for a reply before re-sending the step's command. */
  SAGA_STEP_TIMEOUT_MS: z.coerce.number().int().min(500).max(300_000).default(15_000),
  SAGA_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(8),
  SAGA_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(60_000).default(1_000),
  SAGA_BATCH_SIZE: z.coerce.number().int().min(1).max(200).default(20),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4004', ...source });
}
