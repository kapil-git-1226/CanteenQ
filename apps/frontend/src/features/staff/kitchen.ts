import type { Order, OrderStatus } from '../orders/types';
import type { KitchenTarget } from './api';

export const COLUMNS: { status: OrderStatus; label: string }[] = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'READY', label: 'Ready' },
];

/** The next kitchen step for an order, or null when only pickup remains. */
export function nextAction(status: OrderStatus): { target: KitchenTarget; label: string } | null {
  switch (status) {
    case 'PLACED':
      return { target: 'ACCEPTED', label: 'Accept' };
    case 'ACCEPTED':
      return { target: 'PREPARING', label: 'Start preparing' };
    case 'PREPARING':
      return { target: 'READY', label: 'Mark ready' };
    default:
      return null;
  }
}

export interface SlotGroup {
  slotId: string;
  startsAt: string;
  endsAt: string;
  orders: Order[];
  /** Total quantity per dish across the orders still to cook (everything not READY). */
  batch: { menuItemId: string; name: string; qty: number }[];
}

/**
 * Group the board by pickup window. The batch counts are derived from confirmed orders that are
 * not ready yet, so a cook sees how many of each dish to make for the window. Nothing is invented:
 * pending checkouts never reach the board, and ready orders are already made.
 */
export function groupBySlot(orders: Order[]): SlotGroup[] {
  const groups = new Map<string, SlotGroup>();
  for (const o of orders) {
    let g = groups.get(o.slotId);
    if (!g) {
      g = {
        slotId: o.slotId,
        startsAt: o.slotStartsAt,
        endsAt: o.slotEndsAt,
        orders: [],
        batch: [],
      };
      groups.set(o.slotId, g);
    }
    g.orders.push(o);
  }
  for (const g of groups.values()) {
    const totals = new Map<string, { menuItemId: string; name: string; qty: number }>();
    for (const o of g.orders) {
      if (o.status === 'READY') continue;
      for (const i of o.items) {
        const t = totals.get(i.menuItemId) ?? {
          menuItemId: i.menuItemId,
          name: i.name ?? i.menuItemId,
          qty: 0,
        };
        t.qty += i.qty;
        totals.set(i.menuItemId, t);
      }
    }
    g.batch = [...totals.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
    g.orders.sort((a, b) => (a.tokenNumber ?? 0) - (b.tokenNumber ?? 0));
  }
  return [...groups.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** A window that starts within this many minutes is urgent: its cards pulse. */
export const URGENT_MINUTES = 15;
export const isUrgent = (startsAt: string, now: number): boolean =>
  new Date(startsAt).getTime() - now <= URGENT_MINUTES * 60_000;
