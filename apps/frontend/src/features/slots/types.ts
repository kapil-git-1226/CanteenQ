/**
 * Client-side mirror of the slot DTOs in `@canteenq/contracts` (the frontend does not import
 * workspace packages). The server stays the authority; these only describe what it returns.
 */
export type CrowdLevel = 'quiet' | 'busy' | 'crowded' | 'full';
export type SlotStatus = 'open' | 'closed';
export type SlotUnavailableReason = 'CLOSED' | 'FULL' | 'CUTOFF' | 'OUTLET_INACTIVE';

export interface Slot {
  id: string;
  outletId: string;
  serviceDate: string;
  startTime: string;
  endTime: string;
  startsAt: string;
  endsAt: string;
  /** When booking stops for this window (start minus the cutoff). Absent on older responses. */
  bookingClosesAt?: string;
  capacity: number;
  held: number;
  booked: number;
  remaining: number;
  status: SlotStatus;
  crowd: CrowdLevel;
  bookable: boolean;
  unavailableReason: SlotUnavailableReason | null;
  version: number;
}

export interface SlotConfig {
  outletId: string;
  openTime: string;
  closeTime: string;
  timezone: string;
  outletActive: boolean;
  durationMins: number;
  defaultCapacity: number;
  cutoffMins: number;
  version: number;
}

export interface SlotConfigInput {
  durationMins: number;
  defaultCapacity: number;
  cutoffMins: number;
}

export interface GenerateResult {
  dates: string[];
  created: number;
  existing: number;
}

export interface SlotList {
  slots: Slot[];
  serviceDate: string;
}

export const CROWD_LABEL: Record<CrowdLevel, string> = {
  quiet: 'Quiet',
  busy: 'Busy',
  crowded: 'Crowded',
  full: 'Full',
};

export const UNAVAILABLE_LABEL: Record<SlotUnavailableReason, string> = {
  CLOSED: 'Closed',
  FULL: 'Full',
  CUTOFF: 'Too soon',
  OUTLET_INACTIVE: 'Unavailable',
};

/** `08:15` becomes `8:15 AM`. Times are the outlet's wall clock, shown as the server sends them. */
export function formatClock(hhmm: string): string {
  const [h = '0', m = '00'] = hhmm.split(':');
  const hour = Number(h);
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${m} ${suffix}`;
}

export function formatWindow(slot: Pick<Slot, 'startTime' | 'endTime'>): string {
  return `${formatClock(slot.startTime)} – ${formatClock(slot.endTime)}`;
}

/** Calendar arithmetic on `YYYY-MM-DD`, independent of the browser's timezone. */
export function addDays(date: string, days: number): string {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Share of the slot already taken, 0 to 100, for the capacity bar. */
export function occupancyPercent(slot: Pick<Slot, 'held' | 'booked' | 'capacity'>): number {
  if (slot.capacity <= 0) return 100;
  return Math.min(100, Math.round(((slot.held + slot.booked) / slot.capacity) * 100));
}
