import { describe, expect, it } from 'vitest';
import {
  canLowerLimitTo,
  canReserveQty,
  computeAvailable,
  isValidStockState,
} from '../../src/domain/inventory-math.js';

describe('computeAvailable', () => {
  it('is null for unlimited stock', () => {
    expect(computeAvailable(null, 3, 2)).toBeNull();
  });
  it('is limit minus held minus allocated for finite stock', () => {
    expect(computeAvailable(10, 3, 2)).toBe(5);
    expect(computeAvailable(5, 5, 0)).toBe(0);
  });
});

describe('isValidStockState', () => {
  it('accepts a consistent finite state and rejects an inconsistent one', () => {
    expect(isValidStockState({ limit: 10, held: 3, allocated: 2, available: 5 })).toBe(true);
    expect(isValidStockState({ limit: 10, held: 3, allocated: 2, available: 4 })).toBe(false);
  });
  it('accepts unlimited stock only with a null available', () => {
    expect(isValidStockState({ limit: null, held: 0, allocated: 0, available: null })).toBe(true);
    expect(isValidStockState({ limit: null, held: 0, allocated: 0, available: 0 })).toBe(false);
  });
  it('rejects negative held/allocated/available', () => {
    expect(isValidStockState({ limit: 10, held: -1, allocated: 0, available: 11 })).toBe(false);
    expect(isValidStockState({ limit: 5, held: 10, allocated: 0, available: -5 })).toBe(false);
  });
});

describe('canReserveQty', () => {
  it('unlimited stock always admits the request', () => {
    expect(canReserveQty({ limit: null, available: null }, 1000)).toBe(true);
  });
  it('finite stock needs enough available units', () => {
    expect(canReserveQty({ limit: 10, available: 3 }, 3)).toBe(true);
    expect(canReserveQty({ limit: 10, available: 3 }, 4)).toBe(false);
  });
});

describe('canLowerLimitTo', () => {
  it('rejects a limit below what is already committed', () => {
    expect(canLowerLimitTo(5, 3, 2)).toBe(true);
    expect(canLowerLimitTo(4, 3, 2)).toBe(false);
  });
});
