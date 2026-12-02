import { createHash } from 'node:crypto';
import type { CheckoutRequest, PaymentMethod } from '@canteenq/contracts';

export interface CartLine {
  menuItemId: string;
  qty: number;
}

const MAX_DISTINCT_ITEMS = 20;
const MAX_QTY_PER_ITEM = 10;

export class CartError extends Error {
  constructor(
    public readonly code: 'TOO_MANY_ITEMS' | 'QTY_TOO_HIGH',
    message: string,
  ) {
    super(message);
    this.name = 'CartError';
  }
}

/**
 * Sum repeated item ids, then sort by id, so the same cart always has one representation
 * (planning.md section 4: "aggregate duplicate item IDs before reservation"). Per-item and
 * distinct-item bounds apply to the aggregated cart.
 */
export function normalizeCart(items: CartLine[]): CartLine[] {
  const totals = new Map<string, number>();
  for (const it of items) totals.set(it.menuItemId, (totals.get(it.menuItemId) ?? 0) + it.qty);
  if (totals.size > MAX_DISTINCT_ITEMS) {
    throw new CartError('TOO_MANY_ITEMS', `at most ${MAX_DISTINCT_ITEMS} different items`);
  }
  const lines = [...totals].map(([menuItemId, qty]) => ({ menuItemId, qty }));
  for (const l of lines) {
    if (l.qty > MAX_QTY_PER_ITEM) {
      throw new CartError('QTY_TOO_HIGH', `at most ${MAX_QTY_PER_ITEM} of one item`);
    }
  }
  return lines.sort((a, b) =>
    a.menuItemId < b.menuItemId ? -1 : a.menuItemId > b.menuItemId ? 1 : 0,
  );
}

/**
 * The canonical hash of what a checkout asked for. Two requests with the same hash are the same
 * request: a retry with the same `Idempotency-Key` must match, and any other body is a conflict.
 */
export function checkoutRequestHash(
  outletId: string,
  slotId: string,
  paymentMethod: PaymentMethod,
  items: CartLine[],
): string {
  const canonical = JSON.stringify([
    outletId,
    slotId,
    paymentMethod,
    items.map((i) => [i.menuItemId, i.qty]),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export interface NormalizedCheckout {
  request: CheckoutRequest;
  items: CartLine[];
  requestHash: string;
}

export function prepareCheckout(request: CheckoutRequest): NormalizedCheckout {
  const items = normalizeCart(request.items);
  return {
    request,
    items,
    requestHash: checkoutRequestHash(
      request.outletId,
      request.slotId,
      request.paymentMethod,
      items,
    ),
  };
}
