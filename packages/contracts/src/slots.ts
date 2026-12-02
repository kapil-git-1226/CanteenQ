import { z } from 'zod';
import { outletIdSchema } from './auth.js';
import { serviceDateSchema } from './catalog.js';

/** Crowd level thresholds (planning.md Phase 3): quiet <50%, busy 50-79%, crowded >=80%, full 100%. */
export const CROWD_LEVELS = ['quiet', 'busy', 'crowded', 'full'] as const;
export const crowdLevelSchema = z.enum(CROWD_LEVELS);
export type CrowdLevel = z.infer<typeof crowdLevelSchema>;

export const SLOT_STATUSES = ['open', 'closed'] as const;
export const slotStatusSchema = z.enum(SLOT_STATUSES);
export type SlotStatus = z.infer<typeof slotStatusSchema>;

/** Why a slot cannot be booked right now; null when it can. */
export const SLOT_UNAVAILABLE_REASONS = ['CLOSED', 'FULL', 'CUTOFF', 'OUTLET_INACTIVE'] as const;
export const slotUnavailableReasonSchema = z.enum(SLOT_UNAVAILABLE_REASONS);
export type SlotUnavailableReason = z.infer<typeof slotUnavailableReasonSchema>;

/** Scheduling limits. Slots are at least 10 minutes so one outlet-day has at most 96 windows. */
export const SLOT_LIMITS = {
  durationMins: { min: 10, max: 120 },
  capacity: { min: 1, max: 500 },
  cutoffMins: { min: 0, max: 120 },
  generateDays: { min: 1, max: 7, default: 2 },
} as const;

export const slotDtoSchema = z.object({
  id: z.string(),
  outletId: z.string(),
  serviceDate: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  /** The instant booking stops: `startsAt` minus the outlet's cutoff. Checkout deadlines use it. */
  bookingClosesAt: z.string(),
  capacity: z.number().int().nonnegative(),
  held: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  status: slotStatusSchema,
  crowd: crowdLevelSchema,
  bookable: z.boolean(),
  unavailableReason: slotUnavailableReasonSchema.nullable(),
  version: z.number().int().nonnegative(),
});
export type SlotDto = z.infer<typeof slotDtoSchema>;

export const slotConfigDtoSchema = z.object({
  outletId: z.string(),
  openTime: z.string(),
  closeTime: z.string(),
  timezone: z.string(),
  outletActive: z.boolean(),
  durationMins: z.number().int(),
  defaultCapacity: z.number().int(),
  cutoffMins: z.number().int(),
  version: z.number().int().nonnegative(),
});
export type SlotConfigDto = z.infer<typeof slotConfigDtoSchema>;

const durationSchema = z
  .number()
  .int()
  .min(SLOT_LIMITS.durationMins.min)
  .max(SLOT_LIMITS.durationMins.max);
const capacitySchema = z.number().int().min(SLOT_LIMITS.capacity.min).max(SLOT_LIMITS.capacity.max);
const cutoffSchema = z
  .number()
  .int()
  .min(SLOT_LIMITS.cutoffMins.min)
  .max(SLOT_LIMITS.cutoffMins.max);

/** Scheduling fields only: opening hours and the active flag belong to the catalog outlet. */
export const updateSlotConfigRequestSchema = z.strictObject({
  durationMins: durationSchema,
  defaultCapacity: capacitySchema,
  cutoffMins: cutoffSchema,
});
export type UpdateSlotConfigRequest = z.infer<typeof updateSlotConfigRequestSchema>;

export const generateSlotsRequestSchema = z.strictObject({
  /** How many service dates to generate, starting today. */
  days: z
    .number()
    .int()
    .min(SLOT_LIMITS.generateDays.min)
    .max(SLOT_LIMITS.generateDays.max)
    .default(SLOT_LIMITS.generateDays.default),
});
export type GenerateSlotsRequest = z.infer<typeof generateSlotsRequestSchema>;

export const generateSlotsResultSchema = z.object({
  dates: z.array(z.string()),
  created: z.number().int().nonnegative(),
  existing: z.number().int().nonnegative(),
});
export type GenerateSlotsResult = z.infer<typeof generateSlotsResultSchema>;

/** Safe slot edits. Capacity cannot drop below held + booked (rejected with 409). */
export const patchSlotRequestSchema = z
  .strictObject({
    capacity: capacitySchema.optional(),
    status: slotStatusSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type PatchSlotRequest = z.infer<typeof patchSlotRequestSchema>;

export const slotListQuerySchema = z.strictObject({
  date: serviceDateSchema.optional(),
});

export const slotOutletParamSchema = z.object({ id: outletIdSchema });
