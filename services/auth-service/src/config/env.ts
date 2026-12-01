import { baseEnvSchema, parseEnv } from '@canteenq/http-common';
import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const envSchema = baseEnvSchema
  .extend({
    MONGODB_URI: z.string().startsWith('mongodb'),
    RABBITMQ_URL: z.string().startsWith('amqp'),
    CLIENT_ORIGIN: z.url().default('http://localhost:5173'),
    JWT_PRIVATE_KEY_PATH: z.string().min(1),
    JWT_PUBLIC_KEY_PATH: z.string().min(1),
    /** Directory of `<service-name>.pem` public keys for allowlisted internal callers. */
    SERVICE_PUBLIC_KEYS_DIR: z.string().min(1),
    JWT_ISSUER: z.string().min(1).default('canteenq-auth'),
    JWT_AUDIENCE: z.string().min(1).default('canteenq-api'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    /** A just-rotated token presented again within this window is a benign race, not theft. */
    REFRESH_REUSE_GRACE_SECONDS: z.coerce.number().int().min(0).max(60).default(10),
    BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
    /** `false` is allowed only for local HTTP development. Production forces Secure cookies. */
    COOKIE_SECURE: bool.optional(),
    /** Optional domain suffix. A suffix alone is not verification of ownership. */
    ALLOWED_EMAIL_DOMAIN: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)
      .optional()
      .or(z.literal('').transform(() => undefined)),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (env.BCRYPT_COST < 12) {
        ctx.addIssue({
          code: 'custom',
          path: ['BCRYPT_COST'],
          message: 'must be >= 12 in production',
        });
      }
      if (env.COOKIE_SECURE === false) {
        ctx.addIssue({
          code: 'custom',
          path: ['COOKIE_SECURE'],
          message: 'must not be false in production',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '4001', ...source });
}
