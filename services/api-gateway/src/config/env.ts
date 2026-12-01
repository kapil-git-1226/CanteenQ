import { baseEnvSchema, optionalUrl, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  AUTH_URL: optionalUrl,
  CATALOG_URL: optionalUrl,
  SLOT_URL: optionalUrl,
  ORDER_URL: optionalUrl,
  PAYMENT_URL: optionalUrl,
  NOTIFICATION_URL: optionalUrl,
  ANALYTICS_URL: optionalUrl,
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4000', ...source });
}
