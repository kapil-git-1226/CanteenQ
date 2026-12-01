import { z } from 'zod';

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  PORT: z.coerce.number().int().min(1).max(65535),
});

/** A URL that may be unset or an empty string (meaning "not enabled in this deployment"). */
export const optionalUrl = z
  .union([z.literal(''), z.string().url()])
  .optional()
  .transform((v) => (v === '' ? undefined : v));

/** Strings that look like unreplaced template placeholders must not reach production. */
const PLACEHOLDER = /(SERVICE_PASSWORD|CHANGE_?ME|PLACEHOLDER|REPLACE_ME)/i;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n - ${issues.join('\n - ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Validate environment variables with a Zod schema. Never echoes values (they may be secrets),
 * only variable names and the reason.
 */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.infer<S> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  const data = result.data as Record<string, unknown>;
  if (data['NODE_ENV'] === 'production') {
    const bad = Object.entries(data)
      .filter(([, v]) => typeof v === 'string' && PLACEHOLDER.test(v))
      .map(([k]) => `${k}: placeholder value is not allowed in production`);
    if (bad.length > 0) throw new EnvValidationError(bad);
  }
  return result.data;
}
