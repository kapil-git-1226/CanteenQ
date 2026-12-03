import { baseEnvSchema, optionalUrl, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const trustProxy = z
  .union([
    z.literal(''),
    z.literal('false'),
    z.literal('true'),
    z.coerce.number().int().min(0).max(10),
  ])
  .optional()
  .transform((v) =>
    v === '' || v === undefined || v === 'false' ? undefined : v === 'true' ? true : v,
  );

const envSchema = baseEnvSchema.extend({
  CLIENT_ORIGIN: z.url().default('http://localhost:5173'),
  AUTH_URL: optionalUrl,
  CATALOG_URL: optionalUrl,
  SLOT_URL: optionalUrl,
  ORDER_URL: optionalUrl,
  PAYMENT_URL: optionalUrl,
  NOTIFICATION_URL: optionalUrl,
  ANALYTICS_URL: optionalUrl,
  JWT_PUBLIC_KEY_PATH: z.string().min(1),
  JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
  JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
  /** The gateway's own key for signing short-lived internal service tokens. */
  SERVICE_PRIVATE_KEY_PATH: z.string().min(1),
  RATE_LIMIT_AUTH_LIMIT: z.coerce.number().int().min(1).max(100_000).default(20),
  RATE_LIMIT_AUTH_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  RATE_LIMIT_GENERAL_LIMIT: z.coerce.number().int().min(1).max(1_000_000).default(300),
  RATE_LIMIT_GENERAL_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  /** Checkout and pickup verification have their own budgets, apart from general browsing. */
  RATE_LIMIT_CHECKOUT_LIMIT: z.coerce.number().int().min(1).max(1_000_000).default(60),
  RATE_LIMIT_CHECKOUT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  RATE_LIMIT_PICKUP_LIMIT: z.coerce.number().int().min(1).max(1_000_000).default(120),
  RATE_LIMIT_PICKUP_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  /** Provider webhooks arrive from a few IPs in bursts: their own budget, apart from users. */
  RATE_LIMIT_WEBHOOK_LIMIT: z.coerce.number().int().min(1).max(1_000_000).default(300),
  RATE_LIMIT_WEBHOOK_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  PROXY_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  /** Set only when running behind a known reverse proxy, so client IPs are trustworthy. */
  TRUST_PROXY: trustProxy,
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4000', ...source });
}
