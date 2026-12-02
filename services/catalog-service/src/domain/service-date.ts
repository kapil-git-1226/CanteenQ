const OUTLET_TIMEZONE = 'Asia/Kolkata';

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: OUTLET_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** `en-CA` formats as YYYY-MM-DD, matching the serviceDate contract. */
export function todayServiceDate(now: Date = new Date()): string {
  return formatter.format(now);
}

export function isValidServiceDateFormat(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}
