import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  RABBITMQ_URL: z.string().startsWith('amqp'),
  CLIENT_ORIGIN: z.url().default('http://localhost:5173'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
  JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
  /** This service's own key, used to sign its internal call to the order service. */
  SERVICE_PRIVATE_KEY_PATH: z.string().min(1),
  ORDER_URL: z.url(),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4006', ...source });
}
