import { z } from 'zod';
import { outletIdSchema } from './auth.js';

/** Service dates and the hour/weekday grouping use the canteen's local time (planning section 4). */
export const ANALYTICS_TIMEZONE = 'Asia/Kolkata';

/** A date range may not exceed this many days, so one request cannot scan the whole history. */
export const ANALYTICS_MAX_RANGE_DAYS = 92;

const serviceDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Filters for `GET /admin/analytics/*`. `data` separates real orders from the labelled synthetic
 * demo history (`demo`), or includes both (`all`, the default, always reported as such).
 */
export const analyticsQuerySchema = z
  .strictObject({
    outletId: outletIdSchema.optional(),
    from: serviceDate.optional(),
    to: serviceDate.optional(),
    data: z.enum(['all', 'real', 'demo']).default('all'),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .superRefine((q, ctx) => {
    if (q.from && q.to) {
      const days = daysBetween(q.from, q.to);
      if (Number.isNaN(days) || days < 0) {
        ctx.addIssue({ code: 'custom', path: ['to'], message: '`to` must not be before `from`' });
      } else if (days + 1 > ANALYTICS_MAX_RANGE_DAYS) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: `the range may not exceed ${ANALYTICS_MAX_RANGE_DAYS} days`,
        });
      }
    }
  });
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/** Whole days from `from` to `to`, inclusive. */
export const rangeDays = (from: string, to: string): number => daysBetween(from, to) + 1;
