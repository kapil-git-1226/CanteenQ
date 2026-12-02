import { describe, expect, it } from 'vitest';
import {
  buildSlotGrid,
  crowdLevel,
  reserveRequestHash,
  unavailableReason,
} from '../../src/domain/slot-grid.js';

describe('buildSlotGrid', () => {
  it('builds back-to-back windows from open to close', () => {
    const grid = buildSlotGrid('08:00', '09:00', 15);
    expect(grid).toEqual([
      { startTime: '08:00', endTime: '08:15' },
      { startTime: '08:15', endTime: '08:30' },
      { startTime: '08:30', endTime: '08:45' },
      { startTime: '08:45', endTime: '09:00' },
    ]);
  });

  it('a 12 hour day at 15 minutes has 48 windows, the last ending at close', () => {
    const grid = buildSlotGrid('08:00', '20:00', 15);
    expect(grid).toHaveLength(48);
    expect(grid.at(-1)).toEqual({ startTime: '19:45', endTime: '20:00' });
  });

  it('drops a trailing partial window instead of running past closing time', () => {
    const grid = buildSlotGrid('08:00', '09:10', 30);
    expect(grid.map((w) => w.startTime)).toEqual(['08:00', '08:30']);
    expect(grid.at(-1)?.endTime).toBe('09:00');
  });

  it('returns nothing for an empty, inverted or zero-length day', () => {
    expect(buildSlotGrid('08:00', '08:00', 15)).toEqual([]);
    expect(buildSlotGrid('20:00', '08:00', 15)).toEqual([]);
    expect(buildSlotGrid('08:00', '08:10', 15)).toEqual([]);
    expect(buildSlotGrid('08:00', '20:00', 0)).toEqual([]);
  });
});

describe('crowdLevel', () => {
  it.each([
    [0, 0, 10, 'quiet'],
    [4, 0, 10, 'quiet'],
    [0, 4, 10, 'quiet'],
    [5, 0, 10, 'busy'],
    [3, 2, 10, 'busy'],
    [7, 0, 10, 'busy'],
    [8, 0, 10, 'crowded'],
    [5, 4, 10, 'crowded'],
    [10, 0, 10, 'full'],
    [6, 4, 10, 'full'],
    [0, 0, 0, 'full'],
  ] as const)('held %i + booked %i of %i is %s', (held, booked, capacity, expected) => {
    expect(crowdLevel(held, booked, capacity)).toBe(expected);
  });

  it('puts the boundaries at exactly 50% and 80%', () => {
    expect(crowdLevel(0, 49, 100)).toBe('quiet');
    expect(crowdLevel(0, 50, 100)).toBe('busy');
    expect(crowdLevel(0, 79, 100)).toBe('busy');
    expect(crowdLevel(0, 80, 100)).toBe('crowded');
    expect(crowdLevel(0, 99, 100)).toBe('crowded');
    expect(crowdLevel(0, 100, 100)).toBe('full');
  });
});

describe('unavailableReason', () => {
  const now = new Date('2026-12-01T06:00:00Z');
  const slot = (over: Partial<Parameters<typeof unavailableReason>[0]> = {}) => ({
    status: 'open' as const,
    startsAt: new Date('2026-12-01T07:00:00Z'),
    capacity: 10,
    held: 0,
    booked: 0,
    ...over,
  });

  it('is bookable when open, in time and not full', () => {
    expect(unavailableReason(slot(), true, 10, now)).toBeNull();
  });

  it('applies the cutoff boundary exactly: a slot starting at now + cutoff is closed to booking', () => {
    const cutoff = 10;
    const start = (offsetMs: number) => new Date(now.getTime() + cutoff * 60_000 + offsetMs);
    expect(unavailableReason(slot({ startsAt: start(1) }), true, cutoff, now)).toBeNull();
    expect(unavailableReason(slot({ startsAt: start(0) }), true, cutoff, now)).toBe('CUTOFF');
    expect(unavailableReason(slot({ startsAt: start(-1) }), true, cutoff, now)).toBe('CUTOFF');
  });

  it('reports the most specific reason first', () => {
    const full = slot({ held: 5, booked: 5 });
    expect(unavailableReason(full, true, 10, now)).toBe('FULL');
    expect(unavailableReason({ ...full, status: 'closed' }, true, 10, now)).toBe('CLOSED');
    expect(unavailableReason({ ...full, status: 'closed' }, false, 10, now)).toBe(
      'OUTLET_INACTIVE',
    );
  });

  it('counts held and booked together against capacity', () => {
    expect(unavailableReason(slot({ held: 6, booked: 3 }), true, 10, now)).toBeNull();
    expect(unavailableReason(slot({ held: 6, booked: 4 }), true, 10, now)).toBe('FULL');
  });
});

describe('reserveRequestHash', () => {
  it('is stable and distinguishes outlet and slot', () => {
    expect(reserveRequestHash('o1', 's1')).toBe(reserveRequestHash('o1', 's1'));
    expect(reserveRequestHash('o1', 's1')).not.toBe(reserveRequestHash('o1', 's2'));
    expect(reserveRequestHash('o1', 's1')).not.toBe(reserveRequestHash('o2', 's1'));
    expect(reserveRequestHash('o1', 's1')).toMatch(/^[0-9a-f]{64}$/);
  });
});
