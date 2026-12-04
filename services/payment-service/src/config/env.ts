import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema
  .extend({
    MONGODB_URI: z.string().startsWith('mongodb'),
    RABBITMQ_URL: z.string().startsWith('amqp'),
    JWT_PUBLIC_KEY_PATH: z.string().min(1),
    JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
    JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
    /** This service's own key, used to sign its internal read of the order's checkout state. */
    SERVICE_PRIVATE_KEY_PATH: z.string().min(1),
    ORDER_URL: z.url(),
    /** Directory of `<service-name>.pem` public keys of services allowed to call `/internal/*`. */
    SERVICE_PUBLIC_KEYS_DIR: z.string().min(1).optional(),
    /** `mock` is deterministic and offline (CI, demos); `razorpay` talks to Razorpay test mode. */
    PAYMENT_PROVIDER: z.enum(['mock', 'razorpay']).default('mock'),
    RAZORPAY_KEY_ID: z.string().optional(),
    RAZORPAY_KEY_SECRET: z.string().optional(),
    RAZORPAY_API_BASE: z.url().default('https://api.razorpay.com/v1'),
    /** Shared secret for the raw-body HMAC on `POST /payments/webhook`. */
    PAYMENT_WEBHOOK_SECRET: z.string().min(16),
    OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(500),
    /** How often the reconciler looks for attempts, refunds and provider calls that are due. */
    RECONCILE_INTERVAL_MS: z.coerce.number().int().min(200).max(300_000).default(3_000),
    /** Gap between two provider polls of the same open attempt. */
    RECONCILE_POLL_GAP_MS: z.coerce.number().int().min(500).max(600_000).default(5_000),
    /** A payment can still arrive this long after the checkout deadline; it is then refunded. */
    LATE_CAPTURE_GRACE_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(1_800_000),
    /** Provider calls that fail without an answer are retried this many times, then flagged. */
    PROVIDER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(6),
    PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(8_000),
  })
  .superRefine((env, ctx) => {
    if (env.PAYMENT_PROVIDER === 'razorpay') {
      for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${key} is required for razorpay` });
        }
      }
      if (env.RAZORPAY_KEY_ID && !env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
        ctx.addIssue({
          code: 'custom',
          path: ['RAZORPAY_KEY_ID'],
          message: 'only Razorpay test keys (rzp_test_...) are accepted',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4005', ...source });
}
