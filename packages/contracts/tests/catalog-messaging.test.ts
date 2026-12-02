import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CATALOG_REASON_CODES, parseMessage } from '../src/index.js';

const base = {
  messageId: randomUUID(),
  version: 1,
  occurredAt: new Date().toISOString(),
  producer: 'order-service',
  correlationId: 'order-1',
  aggregateId: 'order-1',
  aggregateVersion: 1,
};

describe('inventory.reserve command', () => {
  const valid = {
    ...base,
    kind: 'command',
    type: 'inventory.reserve',
    payload: {
      orderId: 'order-1',
      outletId: 'main-canteen',
      serviceDate: '2026-01-01',
      items: [{ menuItemId: 'm1', qty: 2 }],
      expiresAt: new Date().toISOString(),
    },
  };

  it('parses a valid command', () => {
    expect(parseMessage(valid).type).toBe('inventory.reserve');
  });

  it('bounds cart size to 20 items and quantity to 10', () => {
    const tooMany = {
      ...valid,
      payload: {
        ...valid.payload,
        items: Array.from({ length: 21 }, (_, i) => ({ menuItemId: `m${i}`, qty: 1 })),
      },
    };
    expect(() => parseMessage(tooMany)).toThrow();
    const tooMuch = {
      ...valid,
      payload: { ...valid.payload, items: [{ menuItemId: 'm1', qty: 11 }] },
    };
    expect(() => parseMessage(tooMuch)).toThrow();
  });

  it('rejects a malformed serviceDate', () => {
    expect(() =>
      parseMessage({ ...valid, payload: { ...valid.payload, serviceDate: '2026-1-1' } }),
    ).toThrow();
  });
});

describe('reply events', () => {
  it('parses inventory.reserved, inventory.reservation_failed and inventory.expired', () => {
    expect(
      parseMessage({
        ...base,
        kind: 'event',
        type: 'inventory.reserved',
        payload: {
          orderId: 'o1',
          reservationId: 'r1',
          outletId: 'main-canteen',
          serviceDate: '2026-01-01',
          items: [{ menuItemId: 'm1', name: 'Dosa', pricePaise: 6000, qty: 1 }],
          totalPaise: 6000,
          state: 'HELD',
          expiresAt: new Date().toISOString(),
        },
      }).type,
    ).toBe('inventory.reserved');

    for (const reasonCode of CATALOG_REASON_CODES) {
      expect(
        parseMessage({
          ...base,
          kind: 'event',
          type: 'inventory.reservation_failed',
          payload: { orderId: 'o1', reasonCode, message: 'x' },
        }).type,
      ).toBe('inventory.reservation_failed');
    }

    expect(
      parseMessage({
        ...base,
        kind: 'event',
        type: 'inventory.expired',
        payload: { orderId: 'o1', reservationId: 'r1' },
      }).type,
    ).toBe('inventory.expired');
  });

  it('rejects an unknown reasonCode', () => {
    expect(() =>
      parseMessage({
        ...base,
        kind: 'event',
        type: 'inventory.reservation_failed',
        payload: { orderId: 'o1', reasonCode: 'NOPE', message: 'x' },
      }),
    ).toThrow();
  });

  it('parses outlet.updated and menu.availability_changed', () => {
    expect(
      parseMessage({
        ...base,
        kind: 'event',
        type: 'outlet.updated',
        payload: { outletId: 'main-canteen', active: true, configVersion: 2 },
      }).type,
    ).toBe('outlet.updated');
    expect(
      parseMessage({
        ...base,
        kind: 'event',
        type: 'menu.availability_changed',
        payload: { outletId: 'main-canteen', menuItemId: 'm1', isAvailable: false, version: 3 },
      }).type,
    ).toBe('menu.availability_changed');
  });
});
