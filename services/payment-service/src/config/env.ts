import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  MONGODB_URI: z.string().startsWith('mongodb'),
  RABBITMQ_URL: z.string().startsWith('amqp'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4005', ...source });
}
