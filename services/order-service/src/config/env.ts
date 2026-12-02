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
  /** Secret from which each order's pickup code is derived. Never logged, never in events. */
  PICKUP_CODE_SECRET: z.string().min(32),
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(500),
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
