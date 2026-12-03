import type { Message } from '@canteenq/contracts';
import { rooms } from './rooms.js';

export interface Emission {
  room: string;
  event: string;
  payload: Record<string, unknown>;
}

const ORDER_EVENTS = new Set([
  'order.confirmed',
  'order.failed',
  'order.cancelled',
  'order.accepted',
  'order.preparing',
  'order.ready',
  'order.picked_up',
  'order.no_show',
]);

/**
 * Turn a domain event into socket emissions. Every payload is an invalidation: identifiers, the
 * new status and the version, never a snapshot of someone's order. A client that gets one
 * re-reads the authoritative state over HTTP, which also repairs any message it missed. The pickup
 * code, items and prices are not carried, and the public rooms get nothing about people.
 */
export function toEmissions(message: Message): Emission[] {
  if (ORDER_EVENTS.has(message.type)) {
    const m = message as Extract<Message, { type: `order.${string}` }>;
    const p = m.payload;
    const status = {
      orderId: p.orderId,
      status: p.status,
      version: p.version,
      outletId: p.outletId,
    };
    const out: Emission[] = [
      { room: rooms.user(p.userId), event: 'order:status', payload: status },
      { room: rooms.order(p.orderId), event: 'order:status', payload: status },
      {
        room: rooms.staff(p.outletId),
        event: 'order:status',
        payload: { ...status, slotId: p.slotId },
      },
    ];
    // "Created" means confirmed: a pending checkout is never announced to the kitchen.
    if (m.type === 'order.confirmed') {
      out.push({
        room: rooms.staff(p.outletId),
        event: 'order:created',
        payload: { orderId: p.orderId, outletId: p.outletId, slotId: p.slotId, version: p.version },
      });
    }
    return out;
  }
  if (message.type === 'slot.updated') {
    const p = message.payload;
    return [
      {
        room: rooms.slots(p.outletId),
        event: 'slot:updated',
        payload: {
          slotId: p.slotId,
          outletId: p.outletId,
          serviceDate: p.serviceDate,
          version: p.version,
        },
      },
    ];
  }
  if (message.type === 'menu.availability_changed') {
    const p = message.payload;
    return [
      {
        room: rooms.menu(p.outletId),
        event: 'menu:availability',
        payload: { outletId: p.outletId, menuItemId: p.menuItemId, version: p.version },
      },
    ];
  }
  return [];
}

/** Broker routing keys the notification queue is bound to. */
export const NOTIFICATION_EVENT_KEYS = [
  ...ORDER_EVENTS,
  'slot.updated',
  'menu.availability_changed',
];
