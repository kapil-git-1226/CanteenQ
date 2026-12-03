import type { OrderStatus } from '@canteenq/contracts';

/** One forward step at a time. Cancellation and pickup have their own guarded paths. */
export const KITCHEN_TRANSITIONS: Readonly<Record<string, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'PREPARING',
  PREPARING: 'READY',
};

/** The status an order must be in for each kitchen target. */
export function sourceStatusFor(target: 'ACCEPTED' | 'PREPARING' | 'READY'): OrderStatus {
  switch (target) {
    case 'ACCEPTED':
      return 'PLACED';
    case 'PREPARING':
      return 'ACCEPTED';
    case 'READY':
      return 'PREPARING';
  }
}

export const EVENT_FOR_STATUS = {
  ACCEPTED: 'order.accepted',
  PREPARING: 'order.preparing',
  READY: 'order.ready',
  PICKED_UP: 'order.picked_up',
  NO_SHOW: 'order.no_show',
} as const;

/** Policy: a READY order is a no-show this long after its pickup window ended (planning.md). */
export const DEFAULT_NO_SHOW_GRACE_MS = 15 * 60_000;

export const isNoShowDue = (slotEndsAt: Date, now: Date, graceMs: number): boolean =>
  now.getTime() - slotEndsAt.getTime() >= graceMs;

/** `YYYY-MM-DD` in Asia/Kolkata, the service date used for tokens and the kitchen day. */
export function serviceDateOf(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
}

export type PickupBlocker = 'NOT_READY' | 'PAYMENT_DUE' | 'ALREADY_PICKED_UP' | 'NOT_COLLECTABLE';

/** Why an order cannot be handed over right now, or null when it can. */
export function pickupBlocker(o: {
  status: OrderStatus;
  paymentStatus: string;
}): PickupBlocker | null {
  if (o.status === 'PICKED_UP') return 'ALREADY_PICKED_UP';
  if (o.status === 'NO_SHOW' || o.status === 'CANCELLED' || o.status === 'FAILED') {
    return 'NOT_COLLECTABLE';
  }
  if (o.status !== 'READY') return 'NOT_READY';
  if (o.paymentStatus === 'PAY_AT_COUNTER') return 'PAYMENT_DUE';
  return null;
}
