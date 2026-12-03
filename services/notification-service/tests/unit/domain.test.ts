import type { Message } from '@canteenq/contracts';
import { describe, expect, it } from 'vitest';
import { NOTIFICATION_EVENT_KEYS, toEmissions } from '../../src/domain/emissions.js';
import { canJoinOrderRoom, canJoinStaffRoom, rooms } from '../../src/domain/rooms.js';

const order = { orderId: 'o1', userId: 'u1', outletId: 'main' };
const student = (sub: string) => ({ sub, role: 'student' as const });
const staff = (outletId: string) => ({ sub: 's', role: 'staff' as const, outletId });
const admin = { sub: 'a', role: 'admin' as const };

describe('who may join which room', () => {
  it('lets only the owner, the outlet staff and admins into an order room', () => {
    expect(canJoinOrderRoom(student('u1'), order)).toBe(true);
    expect(canJoinOrderRoom(student('u2'), order)).toBe(false);
    expect(canJoinOrderRoom(staff('main'), order)).toBe(true);
    expect(canJoinOrderRoom(staff('other'), order)).toBe(false);
    expect(canJoinOrderRoom(admin, order)).toBe(true);
  });

  it('keeps students out of kitchen rooms and staff in their own outlet', () => {
    expect(canJoinStaffRoom(student('u1'), 'main')).toBe(false);
    expect(canJoinStaffRoom(staff('main'), 'main')).toBe(true);
    expect(canJoinStaffRoom(staff('main'), 'other')).toBe(false);
    expect(canJoinStaffRoom({ sub: 's', role: 'staff' }, 'main')).toBe(false);
    expect(canJoinStaffRoom(admin, 'other')).toBe(true);
  });
});

const orderEvent = (type: string): Message =>
  ({
    messageId: 'm1',
    kind: 'event',
    type,
    version: 1,
    occurredAt: '2030-06-10T02:00:00.000Z',
    producer: 'order-service',
    correlationId: 'o1',
    aggregateId: 'o1',
    aggregateVersion: 1,
    payload: {
      orderId: 'o1',
      userId: 'u1',
      outletId: 'main',
      slotId: 's1',
      serviceDate: '2030-06-10',
      status: 'READY',
      tokenNumber: 7,
      totalPaise: 5000,
      items: [{ menuItemId: 'm', name: 'Samosa', pricePaise: 2500, qty: 2 }],
      version: 4,
    },
  }) as unknown as Message;

describe('emissions', () => {
  it('sends an order status invalidation to the owner, the order room and the kitchen only', () => {
    const out = toEmissions(orderEvent('order.ready'));
    expect(out.map((e) => e.room).sort()).toEqual(
      [rooms.user('u1'), rooms.order('o1'), rooms.staff('main')].sort(),
    );
    expect(out.every((e) => e.event === 'order:status')).toBe(true);
  });

  it('carries identifiers, status and version, never items, prices or the pickup code', () => {
    const json = JSON.stringify(toEmissions(orderEvent('order.ready')));
    expect(json).toContain('"version":4');
    expect(json).not.toMatch(/Samosa|pricePaise|totalPaise|pickupCode|items/);
  });

  it('announces a new order to the kitchen only once it is confirmed', () => {
    const confirmed = toEmissions(orderEvent('order.confirmed'));
    expect(
      confirmed.some((e) => e.event === 'order:created' && e.room === rooms.staff('main')),
    ).toBe(true);
    const ready = toEmissions(orderEvent('order.ready'));
    expect(ready.some((e) => e.event === 'order:created')).toBe(false);
  });

  it('routes slot and menu changes to the outlet public rooms, with no personal data', () => {
    const slot = toEmissions({
      ...orderEvent('slot.updated'),
      payload: {
        slotId: 's1',
        outletId: 'main',
        serviceDate: '2030-06-10',
        capacity: 10,
        held: 1,
        booked: 2,
        status: 'open',
        version: 3,
      },
    } as unknown as Message);
    expect(slot).toEqual([
      {
        room: rooms.slots('main'),
        event: 'slot:updated',
        payload: { slotId: 's1', outletId: 'main', serviceDate: '2030-06-10', version: 3 },
      },
    ]);
    const menu = toEmissions({
      ...orderEvent('menu.availability_changed'),
      payload: { outletId: 'main', menuItemId: 'm1', isAvailable: false, version: 2 },
    } as unknown as Message);
    expect(menu[0]).toMatchObject({ room: rooms.menu('main'), event: 'menu:availability' });
  });

  it('ignores events it has no room for, and binds every kitchen event', () => {
    expect(toEmissions(orderEvent('system.smoke'))).toEqual([]);
    for (const k of [
      'order.accepted',
      'order.preparing',
      'order.ready',
      'order.picked_up',
      'order.no_show',
    ]) {
      expect(NOTIFICATION_EVENT_KEYS).toContain(k);
    }
  });
});
