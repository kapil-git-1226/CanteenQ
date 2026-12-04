import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  MONGODB_URI: z.string().startsWith('mongodb'),
  RABBITMQ_URL: z.string().startsWith('amqp'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
  JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
  /** Only the rebuild command needs these: it reads each owner's paginated snapshots. */
  SERVICE_PRIVATE_KEY_PATH: z.string().min(1).optional(),
  ORDER_URL: z.url().optional(),
  PAYMENT_URL: z.url().optional(),
  SLOT_URL: z.url().optional(),
  /** Default window of the dashboard when no range is asked for. */
  DEFAULT_RANGE_DAYS: z.coerce.number().int().min(1).max(92).default(30),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4007', ...source });
}
