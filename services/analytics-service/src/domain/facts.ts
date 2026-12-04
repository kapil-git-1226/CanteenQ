import type { OrderSnapshot } from '@canteenq/contracts';
import type { OrderFact } from '../models/facts.model.js';

export type OrderFactData = Omit<OrderFact, '_id'>;

const toDate = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** First time the order reached each status, from its recorded history. */
function firstReached(history: OrderSnapshot['history']): Map<string, Date> {
  const out = new Map<string, Date>();
  for (const h of history ?? []) {
    const at = toDate(h.at);
    if (at && !out.has(h.status)) out.set(h.status, at);
  }
  return out;
}

/**
 * Turn an owner snapshot into the fact analytics keeps. Pure: no I/O, no clock beyond `appliedAt`.
 * Timestamps come from the order's own history, and a check-in is kept only if one was recorded.
 */
export function orderFactFrom(
  s: OrderSnapshot,
  synthetic: boolean,
  appliedAt: Date,
): OrderFactData {
  const at = firstReached(s.history);
  return {
    orderId: s.orderId,
    outletId: s.outletId,
    slotId: s.slotId,
    serviceDate: s.serviceDate,
    slotStartsAt: toDate(s.slotStartsAt),
    status: s.status,
    version: s.version,
    totalPaise: s.totalPaise,
    items: s.items.map((i) => ({
      menuItemId: i.menuItemId,
      name: i.name,
      pricePaise: i.pricePaise,
      qty: i.qty,
    })),
    paymentMethod: s.paymentMethod ?? null,
    paymentStatus: s.paymentStatus ?? null,
    createdAt: toDate(s.createdAt),
    placedAt: at.get('PLACED') ?? null,
    acceptedAt: at.get('ACCEPTED') ?? null,
    preparingAt: at.get('PREPARING') ?? null,
    readyAt: at.get('READY') ?? null,
    pickedUpAt: at.get('PICKED_UP') ?? null,
    noShowAt: at.get('NO_SHOW') ?? null,
    cancelledAt: at.get('CANCELLED') ?? null,
    failedAt: at.get('FAILED') ?? null,
    checkInAt: toDate(s.checkInAt),
    synthetic,
    appliedAt,
  };
}

/** Orders that reached PLACED at some point and were not cancelled: real demand on the kitchen. */
export const DEMAND_FILTER = { placedAt: { $ne: null }, status: { $ne: 'CANCELLED' } } as const;
