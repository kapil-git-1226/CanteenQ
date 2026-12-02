import { describe, expect, it } from 'vitest';
import {
  CartError,
  checkoutRequestHash,
  normalizeCart,
  prepareCheckout,
} from '../../src/domain/checkout.js';
import { derivePickupCode, hashPickupCode } from '../../src/domain/pickup-code.js';

const SLOT = 'a'.repeat(24);

describe('normalizeCart', () => {
  it('sums repeated items and sorts by id', () => {
    expect(
      normalizeCart([
        { menuItemId: 'b', qty: 1 },
        { menuItemId: 'a', qty: 2 },
        { menuItemId: 'b', qty: 3 },
      ]),
    ).toEqual([
      { menuItemId: 'a', qty: 2 },
      { menuItemId: 'b', qty: 4 },
    ]);
  });

  it('rejects more than 10 of one item after summing, and more than 20 distinct items', () => {
    expect(() =>
      normalizeCart([
        { menuItemId: 'a', qty: 6 },
        { menuItemId: 'a', qty: 6 },
      ]),
    ).toThrow(CartError);
    const twentyOne = Array.from({ length: 21 }, (_, i) => ({ menuItemId: `m${i}`, qty: 1 }));
    expect(() => normalizeCart(twentyOne)).toThrow(/at most 20/);
    expect(normalizeCart(twentyOne.slice(0, 20))).toHaveLength(20);
    expect(normalizeCart([{ menuItemId: 'a', qty: 10 }])).toEqual([{ menuItemId: 'a', qty: 10 }]);
  });
});

describe('checkout request hash', () => {
  const base = { outletId: 'main-canteen', slotId: SLOT, paymentMethod: 'PAY_AT_COUNTER' as const };

  it('is the same for the same cart however it is ordered or split', () => {
    const a = prepareCheckout({
      ...base,
      items: [
        { menuItemId: 'x', qty: 1 },
        { menuItemId: 'y', qty: 2 },
      ],
    });
    const b = prepareCheckout({
      ...base,
      items: [
        { menuItemId: 'y', qty: 1 },
        { menuItemId: 'x', qty: 1 },
        { menuItemId: 'y', qty: 1 },
      ],
    });
    expect(a.requestHash).toBe(b.requestHash);
    expect(a.requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ['another outlet', { outletId: 'north-cafe' }],
    ['another slot', { slotId: 'b'.repeat(24) }],
    ['another quantity', { items: [{ menuItemId: 'x', qty: 2 }] }],
    ['another item', { items: [{ menuItemId: 'z', qty: 1 }] }],
  ])('differs for %s', (_label, over) => {
    const a = prepareCheckout({ ...base, items: [{ menuItemId: 'x', qty: 1 }] });
    const b = prepareCheckout({ ...base, items: [{ menuItemId: 'x', qty: 1 }], ...over });
    expect(a.requestHash).not.toBe(b.requestHash);
  });

  it('is a plain function of its inputs', () => {
    const items = [{ menuItemId: 'x', qty: 1 }];
    expect(checkoutRequestHash('o', SLOT, 'PAY_AT_COUNTER', items)).toBe(
      checkoutRequestHash('o', SLOT, 'PAY_AT_COUNTER', items),
    );
  });
});

describe('pickup code', () => {
  const secret = 's'.repeat(40);

  it('is stable for an order, differs between orders and secrets, and has a fixed shape', () => {
    const a = derivePickupCode(secret, 'order-1');
    expect(derivePickupCode(secret, 'order-1')).toBe(a);
    expect(derivePickupCode(secret, 'order-2')).not.toBe(a);
    expect(derivePickupCode('t'.repeat(40), 'order-1')).not.toBe(a);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{24}$/);
  });

  it('never repeats across many orders', () => {
    const codes = new Set(
      Array.from({ length: 5000 }, (_, i) => derivePickupCode(secret, `o${i}`)),
    );
    expect(codes.size).toBe(5000);
  });

  it('stores only a hash that does not reveal the code and ignores case', () => {
    const code = derivePickupCode(secret, 'order-1');
    const hash = hashPickupCode(code);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(code);
    expect(hashPickupCode(code.toLowerCase())).toBe(hash);
  });
});
