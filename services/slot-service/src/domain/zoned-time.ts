/**
 * Timezone-safe conversion between an outlet's wall-clock times and UTC instants. Uses `Intl`
 * only (no timezone library), and computes offsets per instant so daylight-saving zones also work.
 * Asia/Kolkata has no DST, but nothing here assumes that.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Throws `RangeError` for an unknown timezone name. */
export function assertValidTimeZone(timeZone: string): void {
  formatterFor(timeZone);
}

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallParts(instantMs: number, timeZone: string): WallParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(instantMs))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return {
    year: out['year']!,
    month: out['month']!,
    day: out['day']!,
    hour: out['hour']!,
    minute: out['minute']!,
    second: out['second']!,
  };
}

/** Offset of `timeZone` from UTC at an instant, in ms (positive east of UTC). */
function offsetMs(instantMs: number, timeZone: string): number {
  const w = wallParts(instantMs, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // Drop sub-second precision on the instant so both sides compare whole seconds.
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** `YYYY-MM-DD` of an instant as seen in `timeZone`. */
export function serviceDateOf(instant: Date, timeZone: string): string {
  const w = wallParts(instant.getTime(), timeZone);
  return `${String(w.year).padStart(4, '0')}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

/** Calendar arithmetic on a `YYYY-MM-DD` string. Independent of any timezone. */
export function addDays(serviceDate: string, days: number): string {
  const [y, m, d] = serviceDate.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function isValidServiceDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * The UTC instant at which the wall clock in `timeZone` reads `date` `time`. During a DST gap
 * (a wall time that never happens) it returns the instant just after the gap.
 */
export function wallTimeToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = offsetMs(guess, timeZone);
  let utc = guess - first;
  const second = offsetMs(utc, timeZone);
  if (second !== first) utc = guess - second;
  return new Date(utc);
}
