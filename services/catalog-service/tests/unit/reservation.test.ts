import { describe, expect, it } from 'vitest';
import {
  canConfirm,
  canRelease,
  computeRequestHash,
  isTerminal,
  normalizeReservationItems,
} from '../../src/domain/reservation.js';

describe('normalizeReservationItems', () => {
  it('aggregates duplicate menu item IDs by summing qty', () => {
    expect(
      normalizeReservationItems([
        { menuItemId: 'b', qty: 2 },
        { menuItemId: 'b', qty: 1 },
      ]),
    ).toEqual([{ menuItemId: 'b', qty: 3 }]);
  });

  it('sorts ascending by menuItemId for a consistent lock order', () => {
    expect(
      normalizeReservationItems([
        { menuItemId: 'c', qty: 1 },
        { menuItemId: 'a', qty: 1 },
        { menuItemId: 'b', qty: 1 },
      ]).map((i) => i.menuItemId),
    ).toEqual(['a', 'b', 'c']);
  });
});

describe('computeRequestHash', () => {
  it('is stable for the same request regardless of item order', () => {
    const h1 = computeRequestHash('o1', '2026-01-01', [
      { menuItemId: 'a', qty: 1 },
      { menuItemId: 'b', qty: 2 },
    ]);
    const h2 = computeRequestHash('o1', '2026-01-01', [
      { menuItemId: 'b', qty: 2 },
      { menuItemId: 'a', qty: 1 },
    ]);
    expect(h1).toBe(h2);
  });

  it('differs when the quantity, outlet or date changes', () => {
    const base = computeRequestHash('o1', '2026-01-01', [{ menuItemId: 'a', qty: 1 }]);
    expect(computeRequestHash('o1', '2026-01-01', [{ menuItemId: 'a', qty: 2 }])).not.toBe(base);
    expect(computeRequestHash('o2', '2026-01-01', [{ menuItemId: 'a', qty: 1 }])).not.toBe(base);
    expect(computeRequestHash('o1', '2026-01-02', [{ menuItemId: 'a', qty: 1 }])).not.toBe(base);
  });
});

describe('state guards', () => {
  it('confirm is only allowed from HELD and not expired', () => {
    expect(canConfirm('HELD', false)).toBe(true);
    expect(canConfirm('HELD', true)).toBe(false);
    expect(canConfirm('CONFIRMED', false)).toBe(false);
    expect(canConfirm('RELEASED', false)).toBe(false);
  });

  it('release is allowed from HELD or CONFIRMED', () => {
    expect(canRelease('HELD')).toBe(true);
    expect(canRelease('CONFIRMED')).toBe(true);
    expect(canRelease('RELEASED')).toBe(false);
    expect(canRelease('EXPIRED')).toBe(false);
  });

  it('RELEASED and EXPIRED are terminal', () => {
    expect(isTerminal('RELEASED')).toBe(true);
    expect(isTerminal('EXPIRED')).toBe(true);
    expect(isTerminal('HELD')).toBe(false);
    expect(isTerminal('CONFIRMED')).toBe(false);
  });
});
