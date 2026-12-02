import { z } from 'zod';
import type { SlotConfig, SlotConfigInput } from './types';

/** Server limits (see `SLOT_LIMITS` in `@canteenq/contracts`). */
export const LIMITS = {
  durationMins: { min: 10, max: 120 },
  defaultCapacity: { min: 1, max: 500 },
  cutoffMins: { min: 0, max: 120 },
} as const;

const wholeNumber = (min: number, max: number) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,4}$/, 'Enter a whole number')
    .refine((v) => Number(v) >= min && Number(v) <= max, `Enter a number from ${min} to ${max}`);

/** Fields are strings so an empty box shows a message instead of silently becoming 0. */
export const slotConfigFormSchema = z.object({
  durationMins: wholeNumber(LIMITS.durationMins.min, LIMITS.durationMins.max),
  defaultCapacity: wholeNumber(LIMITS.defaultCapacity.min, LIMITS.defaultCapacity.max),
  cutoffMins: wholeNumber(LIMITS.cutoffMins.min, LIMITS.cutoffMins.max),
});
export type SlotConfigFormValues = z.infer<typeof slotConfigFormSchema>;

export function formValuesFromConfig(c: SlotConfig): SlotConfigFormValues {
  return {
    durationMins: String(c.durationMins),
    defaultCapacity: String(c.defaultCapacity),
    cutoffMins: String(c.cutoffMins),
  };
}

export function toConfigInput(v: SlotConfigFormValues): SlotConfigInput {
  return {
    durationMins: Number(v.durationMins),
    defaultCapacity: Number(v.defaultCapacity),
    cutoffMins: Number(v.cutoffMins),
  };
}

/** A per-slot capacity box: whole number from 1 to 500. */
export function parseCapacity(raw: string): number | null {
  const v = raw.trim();
  if (!/^\d{1,4}$/.test(v)) return null;
  const n = Number(v);
  return n >= LIMITS.defaultCapacity.min && n <= LIMITS.defaultCapacity.max ? n : null;
}
