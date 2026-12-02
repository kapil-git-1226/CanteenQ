import { describe, expect, it } from 'vitest';
import { isValidServiceDateFormat, todayServiceDate } from '../../src/domain/service-date.js';

describe('todayServiceDate', () => {
  it('formats as YYYY-MM-DD in Asia/Kolkata', () => {
    expect(todayServiceDate(new Date('2026-01-01T20:00:00Z'))).toBe('2026-01-02');
    expect(todayServiceDate(new Date('2026-01-01T17:00:00Z'))).toBe('2026-01-01');
  });
});

describe('isValidServiceDateFormat', () => {
  it('accepts YYYY-MM-DD and rejects everything else', () => {
    expect(isValidServiceDateFormat('2026-01-01')).toBe(true);
    expect(isValidServiceDateFormat('2026-1-1')).toBe(false);
    expect(isValidServiceDateFormat('not-a-date')).toBe(false);
  });
});
