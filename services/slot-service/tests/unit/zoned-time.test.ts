import { describe, expect, it } from 'vitest';
import {
  addDays,
  assertValidTimeZone,
  isValidServiceDate,
  serviceDateOf,
  wallTimeToUtc,
} from '../../src/domain/zoned-time.js';

const KOLKATA = 'Asia/Kolkata';
const NEW_YORK = 'America/New_York';

describe('wallTimeToUtc', () => {
  it('converts Asia/Kolkata (UTC+05:30, no DST) to UTC', () => {
    expect(wallTimeToUtc('2026-12-01', '08:00', KOLKATA).toISOString()).toBe(
      '2026-12-01T02:30:00.000Z',
    );
    expect(wallTimeToUtc('2026-12-01', '00:00', KOLKATA).toISOString()).toBe(
      '2026-11-30T18:30:00.000Z',
    );
  });

  it('follows daylight saving: New York is UTC-5 in winter and UTC-4 in summer', () => {
    expect(wallTimeToUtc('2026-01-15', '12:00', NEW_YORK).toISOString()).toBe(
      '2026-01-15T17:00:00.000Z',
    );
    expect(wallTimeToUtc('2026-07-15', '12:00', NEW_YORK).toISOString()).toBe(
      '2026-07-15T16:00:00.000Z',
    );
  });

  it('is correct on the day the clocks change (US spring forward, 2026-03-08)', () => {
    // 01:30 is still standard time (UTC-5); 03:30 is already daylight time (UTC-4).
    expect(wallTimeToUtc('2026-03-08', '01:30', NEW_YORK).toISOString()).toBe(
      '2026-03-08T06:30:00.000Z',
    );
    expect(wallTimeToUtc('2026-03-08', '03:30', NEW_YORK).toISOString()).toBe(
      '2026-03-08T07:30:00.000Z',
    );
  });

  it('round-trips with serviceDateOf', () => {
    const instant = wallTimeToUtc('2026-12-01', '23:45', KOLKATA);
    expect(serviceDateOf(instant, KOLKATA)).toBe('2026-12-01');
    expect(serviceDateOf(new Date(instant.getTime() + 20 * 60_000), KOLKATA)).toBe('2026-12-02');
  });
});

describe('serviceDateOf', () => {
  it('uses the outlet timezone, not UTC', () => {
    // 20:00 UTC on 1 Dec is already 01:30 on 2 Dec in Kolkata.
    expect(serviceDateOf(new Date('2026-12-01T20:00:00Z'), KOLKATA)).toBe('2026-12-02');
    expect(serviceDateOf(new Date('2026-12-01T20:00:00Z'), 'UTC')).toBe('2026-12-01');
  });
});

describe('calendar helpers', () => {
  it('adds days across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('validates real calendar dates only', () => {
    expect(isValidServiceDate('2026-12-01')).toBe(true);
    expect(isValidServiceDate('2026-02-30')).toBe(false);
    expect(isValidServiceDate('2026-13-01')).toBe(false);
    expect(isValidServiceDate('01-12-2026')).toBe(false);
  });

  it('rejects an unknown timezone', () => {
    expect(() => assertValidTimeZone('Mars/Olympus')).toThrow(RangeError);
    expect(() => assertValidTimeZone(KOLKATA)).not.toThrow();
  });
});
