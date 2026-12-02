import { createHash } from 'node:crypto';
import type { CrowdLevel, SlotUnavailableReason } from '@canteenq/contracts';

export interface TimeWindow {
  startTime: string;
  endTime: string;
}

const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m;
};

const toHhmm = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Back-to-back windows of `durationMins` from `openTime`, each ending at or before `closeTime`.
 * A trailing partial window is dropped. Returns [] for an empty or inverted day.
 */
export function buildSlotGrid(
  openTime: string,
  closeTime: string,
  durationMins: number,
): TimeWindow[] {
  const open = toMinutes(openTime);
  const close = toMinutes(closeTime);
  if (durationMins <= 0 || close <= open) return [];
  const windows: TimeWindow[] = [];
  for (let start = open; start + durationMins <= close; start += durationMins) {
    windows.push({ startTime: toHhmm(start), endTime: toHhmm(start + durationMins) });
  }
  return windows;
}

/**
 * Crowd level from occupancy (held + booked) over capacity: quiet under 50%, busy 50-79%,
 * crowded from 80%, full at 100%. A slot with no capacity is full.
 */
export function crowdLevel(held: number, booked: number, capacity: number): CrowdLevel {
  if (capacity <= 0) return 'full';
  const used = held + booked;
  if (used >= capacity) return 'full';
  const ratio = used / capacity;
  if (ratio >= 0.8) return 'crowded';
  if (ratio >= 0.5) return 'busy';
  return 'quiet';
}

export interface AvailabilityInput {
  status: 'open' | 'closed';
  startsAt: Date;
  capacity: number;
  held: number;
  booked: number;
}

/** The first reason a slot cannot be booked at `now`, or null. Order is most to least specific. */
export function unavailableReason(
  slot: AvailabilityInput,
  outletActive: boolean,
  cutoffMins: number,
  now: Date,
): SlotUnavailableReason | null {
  if (!outletActive) return 'OUTLET_INACTIVE';
  if (slot.status === 'closed') return 'CLOSED';
  if (slot.startsAt.getTime() <= now.getTime() + cutoffMins * 60_000) return 'CUTOFF';
  if (slot.held + slot.booked >= slot.capacity) return 'FULL';
  return null;
}

/** Hash of what a reserve command asked for, so a reused orderId with other input is detectable. */
export function reserveRequestHash(outletId: string, slotId: string): string {
  return createHash('sha256').update(`${outletId}|${slotId}`).digest('hex');
}
