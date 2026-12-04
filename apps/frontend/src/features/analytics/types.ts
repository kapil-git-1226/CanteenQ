/**
 * Client-side mirror of the analytics service responses (the frontend does not import workspace
 * packages). The server stays the authority; these only describe what it returns.
 */
export type DataChoice = 'all' | 'real' | 'demo';

export interface Meta {
  outletId: string | null;
  from: string;
  to: string;
  timezone: string;
  data: DataChoice;
  /** True when the numbers include the labelled synthetic demo history. */
  containsDemoData: boolean;
  generatedAt: string;
}

export interface Averaged {
  avgMinutes: number | null;
  samples: number;
}

export interface Overview {
  meta: Meta;
  totals: {
    orders: number;
    active: number;
    pickedUp: number;
    noShow: number;
    cancelled: number;
    failed: number;
  };
  revenue: {
    onlineCapturedPaise: number;
    onlineRefundedPaise: number;
    counterRecordedPaise: number;
    netPaise: number;
    basis: string;
  };
  noShowRate: number | null;
  utilization: {
    bookedSlots: number;
    capacity: number;
    ratio: number | null;
    slots: number;
    note: string;
  };
  timing: { collected: number; lead: Averaged; prep: Averaged; wait: Averaged };
  daily: Array<{ date: string; orders: number; revenuePaise: number }>;
}

export interface PeakHours {
  meta: Meta;
  cells: Array<{ weekday: number; hour: number; orders: number; avgPerDay: number }>;
  weekdayDays: Record<string, number>;
  busiest: Array<{ weekday: number; hour: number; orders: number; avgPerDay: number }>;
  basis: string;
}

export interface TopItems {
  meta: Meta;
  items: Array<{ menuItemId: string; name: string | null; units: number; revenuePaise: number }>;
}

export interface WaitTimes {
  meta: Meta;
  collected: number;
  lead: Averaged;
  prep: Averaged;
  wait: Averaged & { coverage: number | null; note: string };
  daily: Array<{
    date: string;
    collected: number;
    wait: Averaged;
    lead: Averaged;
    prep: Averaged;
  }>;
}

export interface NoShows {
  meta: Meta;
  totals: {
    noShow: number;
    pickedUp: number;
    rate: number | null;
    wasteUnits: number;
    wasteValuePaise: number;
  };
  daily: Array<{ date: string; noShow: number; pickedUp: number; rate: number | null }>;
  wasteNote: string;
}

export interface ProjectionStatus {
  lastUpdatedAt: string | null;
  lastEventAt: string | null;
  lastProcessingDelayMs: number | null;
  eventsApplied: number;
  staleIgnored: number;
  orders: { real: number; demo: number };
  containsDemoData: boolean;
}

export interface Filters {
  outletId: string | null;
  from: string;
  to: string;
  data: DataChoice;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** Today's date in the canteen's time zone (service dates are local dates). */
export function todayLocal(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function daysAgo(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export const formatHour = (h: number): string =>
  `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'am' : 'pm'}`;
