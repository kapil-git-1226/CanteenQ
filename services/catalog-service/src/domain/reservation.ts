import { createHash } from 'node:crypto';

export interface CartItemInput {
  menuItemId: string;
  qty: number;
}

/**
 * Aggregate duplicate menu item IDs (sum qty) then sort ascending by ID, so every reservation
 * attempt touches Inventory documents in the same order and never deadlocks against another
 * (planning.md section 4: "sequentially in sorted item ID order").
 */
export function normalizeReservationItems(items: CartItemInput[]): CartItemInput[] {
  const byId = new Map<string, number>();
  for (const it of items) byId.set(it.menuItemId, (byId.get(it.menuItemId) ?? 0) + it.qty);
  return [...byId.entries()]
    .map(([menuItemId, qty]) => ({ menuItemId, qty }))
    .sort((a, b) => a.menuItemId.localeCompare(b.menuItemId));
}

/** Deterministic fingerprint of a reserve request, used to detect a changed retry payload. */
export function computeRequestHash(
  outletId: string,
  serviceDate: string,
  items: CartItemInput[],
): string {
  const normalized = normalizeReservationItems(items);
  const json = JSON.stringify({ outletId, serviceDate, items: normalized });
  return createHash('sha256').update(json).digest('hex');
}

export type ReservationState = 'HELD' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';

/** HELD -> CONFIRMED -> RELEASED; HELD -> EXPIRED/RELEASED; RELEASED/EXPIRED are terminal. */
export function canConfirm(state: ReservationState, expired: boolean): boolean {
  return state === 'HELD' && !expired;
}

/** A confirmed reservation can still be released (order recovery after a later failure). */
export function canRelease(state: ReservationState): boolean {
  return state === 'HELD' || state === 'CONFIRMED';
}

export function isTerminal(state: ReservationState): boolean {
  return state === 'RELEASED' || state === 'EXPIRED';
}
