import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  MONGODB_URI: z.string().startsWith('mongodb'),
  RABBITMQ_URL: z.string().startsWith('amqp'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
  JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
  /** Directory of `<service-name>.pem` public keys for allowlisted internal callers. */
  SERVICE_PUBLIC_KEYS_DIR: z.string().min(1),
  /** This service's own key, used to sign internal calls to the catalog. */
  SERVICE_PRIVATE_KEY_PATH: z.string().min(1),
  CATALOG_URL: z.url(),
  RESERVATION_EXPIRY_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(2_000),
  RESERVATION_EXPIRY_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(500),
  /** How often the worker makes sure upcoming slots exist. Generation is idempotent. */
  SLOT_GENERATION_INTERVAL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(900_000),
  /** Service dates kept generated ahead, starting today (2 = today and tomorrow). */
  SLOT_GENERATION_DAYS: z.coerce.number().int().min(1).max(7).default(2),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4003', ...source });
}
