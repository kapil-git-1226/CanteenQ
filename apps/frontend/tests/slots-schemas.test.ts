import { describe, expect, it } from 'vitest';
import {
  formValuesFromConfig,
  parseCapacity,
  slotConfigFormSchema,
  toConfigInput,
} from '../src/features/slots/schemas';
import {
  addDays,
  formatClock,
  formatWindow,
  occupancyPercent,
  type SlotConfig,
} from '../src/features/slots/types';

describe('time formatting', () => {
  it('shows the outlet wall clock in 12 hour form', () => {
    expect(formatClock('08:00')).toBe('8:00 AM');
    expect(formatClock('08:15')).toBe('8:15 AM');
    expect(formatClock('12:00')).toBe('12:00 PM');
    expect(formatClock('00:30')).toBe('12:30 AM');
    expect(formatClock('19:45')).toBe('7:45 PM');
  });

  it('formats a window', () => {
    expect(formatWindow({ startTime: '09:00', endTime: '09:15' })).toBe('9:00 AM – 9:15 AM');
  });

  it('adds days across month and year ends without using the browser timezone', () => {
    expect(addDays('2030-06-10', 1)).toBe('2030-06-11');
    expect(addDays('2030-12-31', 1)).toBe('2031-01-01');
    expect(addDays('2030-02-28', 1)).toBe('2030-03-01');
  });
});

describe('occupancy', () => {
  it('is the share of capacity held or booked, capped at 100', () => {
    expect(occupancyPercent({ held: 0, booked: 0, capacity: 10 })).toBe(0);
    expect(occupancyPercent({ held: 2, booked: 3, capacity: 10 })).toBe(50);
    expect(occupancyPercent({ held: 5, booked: 5, capacity: 10 })).toBe(100);
    expect(occupancyPercent({ held: 9, booked: 9, capacity: 10 })).toBe(100);
    expect(occupancyPercent({ held: 0, booked: 0, capacity: 0 })).toBe(100);
  });
});

describe('slot settings form', () => {
  const valid = { durationMins: '15', defaultCapacity: '10', cutoffMins: '10' };

  it('accepts the documented ranges and converts to numbers', () => {
    expect(slotConfigFormSchema.safeParse(valid).success).toBe(true);
    expect(toConfigInput(valid)).toEqual({ durationMins: 15, defaultCapacity: 10, cutoffMins: 10 });
    expect(slotConfigFormSchema.safeParse({ ...valid, cutoffMins: '0' }).success).toBe(true);
  });

  it.each([
    ['window too short', { durationMins: '5' }],
    ['window too long', { durationMins: '121' }],
    ['no capacity', { defaultCapacity: '0' }],
    ['capacity too high', { defaultCapacity: '501' }],
    ['cutoff too long', { cutoffMins: '121' }],
    ['empty', { cutoffMins: '' }],
    ['not a number', { durationMins: 'abc' }],
    ['negative', { defaultCapacity: '-3' }],
  ])('rejects %s', (_label, over) => {
    expect(slotConfigFormSchema.safeParse({ ...valid, ...over }).success).toBe(false);
  });

  it('round-trips an existing config into the form', () => {
    const config: SlotConfig = {
      outletId: 'main-canteen',
      openTime: '08:00',
      closeTime: '20:00',
      timezone: 'Asia/Kolkata',
      outletActive: true,
      durationMins: 20,
      defaultCapacity: 12,
      cutoffMins: 5,
      version: 3,
    };
    expect(formValuesFromConfig(config)).toEqual({
      durationMins: '20',
      defaultCapacity: '12',
      cutoffMins: '5',
    });
  });

  it('parses a per-slot capacity box', () => {
    expect(parseCapacity('12')).toBe(12);
    expect(parseCapacity(' 500 ')).toBe(500);
    for (const bad of ['', '0', '501', 'x', '-1', '1.5']) expect(parseCapacity(bad)).toBeNull();
  });
});
