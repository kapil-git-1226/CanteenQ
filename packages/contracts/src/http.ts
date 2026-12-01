import { z } from 'zod';

/** Machine-readable error codes shared by all services (planning.md section 7). */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const HTTP_STATUS_BY_CODE: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export const apiErrorSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  requestId: z.string(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

export const healthStatusSchema = z.enum(['ok', 'degraded', 'down']);
export type HealthStatus = z.infer<typeof healthStatusSchema>;

export const checkResultSchema = z.object({
  status: z.enum(['up', 'down', 'not_enabled']),
  latencyMs: z.number().optional(),
  error: z.string().optional(),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

export const readinessSchema = z.object({
  status: healthStatusSchema,
  service: z.string(),
  checks: z.record(z.string(), checkResultSchema),
});
export type Readiness = z.infer<typeof readinessSchema>;
