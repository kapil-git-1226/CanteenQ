import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_ROUTING_KEYS,
  SLOT_REASON_CODES,
  generateSlotsRequestSchema,
  parseMessage,
  patchSlotRequestSchema,
  updateSlotConfigRequestSchema,
} from '../src/index.js';

const envelope = (type: string, kind: 'command' | 'event', payload: unknown) => ({
  messageId: randomUUID(),
  kind,
  type,
  version: 1,
  occurredAt: '2026-12-01T06:00:00.000Z',
  producer: 'test',
  correlationId: 'order-1',
  aggregateId: 'order-1',
  aggregateVersion: 1,
  payload,
});

describe('slot messages', () => {
  it('parses each slot command', () => {
    expect(
      parseMessage(
        envelope('slot.reserve', 'command', {
          orderId: 'o1',
          outletId: 'main-canteen',
          slotId: 'a'.repeat(24),
          expiresAt: '2026-12-01T06:10:00.000Z',
        }),
      ).type,
    ).toBe('slot.reserve');
    expect(parseMessage(envelope('slot.confirm', 'command', { orderId: 'o1' })).type).toBe(
      'slot.confirm',
    );
    expect(parseMessage(envelope('slot.release', 'command', { orderId: 'o1' })).type).toBe(
      'slot.release',
    );
  });

  it('rejects a reserve command with no slot or a malformed deadline', () => {
    const base = { orderId: 'o1', outletId: 'main-canteen', expiresAt: '2026-12-01T06:10:00.000Z' };
    expect(() => parseMessage(envelope('slot.reserve', 'command', base))).toThrow();
    expect(() =>
      parseMessage(
        envelope('slot.reserve', 'command', { ...base, slotId: 's', expiresAt: 'soon' }),
      ),
    ).toThrow();
  });

  it('accepts a failure event with a known reason and rejects an unknown one', () => {
    for (const reasonCode of SLOT_REASON_CODES) {
      expect(() =>
        parseMessage(
          envelope('slot.reservation_failed', 'event', { orderId: 'o1', reasonCode, message: 'x' }),
        ),
      ).not.toThrow();
    }
    expect(() =>
      parseMessage(
        envelope('slot.reservation_failed', 'event', {
          orderId: 'o1',
          reasonCode: 'WHATEVER',
          message: 'x',
        }),
      ),
    ).toThrow();
  });

  it('accepts null optional fields, as produced by a round trip through MongoDB', () => {
    expect(() =>
      parseMessage({
        ...envelope('slot.released', 'event', {
          orderId: 'o1',
          reservationId: null,
          slotId: null,
          state: 'RELEASED',
        }),
        causationId: null,
      }),
    ).not.toThrow();
  });

  it('parses slot.updated with a status of open or closed only', () => {
    const payload = {
      slotId: 's1',
      outletId: 'main-canteen',
      serviceDate: '2026-12-01',
      capacity: 10,
      held: 1,
      booked: 2,
      version: 4,
    };
    expect(() =>
      parseMessage(envelope('slot.updated', 'event', { ...payload, status: 'open' })),
    ).not.toThrow();
    expect(() =>
      parseMessage(envelope('slot.updated', 'event', { ...payload, status: 'broken' })),
    ).toThrow();
  });

  it('routes slot commands on their own keys', () => {
    expect(COMMAND_ROUTING_KEYS.slotReserve).toBe('slot.reserve');
    expect(COMMAND_ROUTING_KEYS.slotConfirm).toBe('slot.confirm');
    expect(COMMAND_ROUTING_KEYS.slotRelease).toBe('slot.release');
  });
});

describe('slot HTTP requests', () => {
  it('bounds the scheduling fields', () => {
    const ok = { durationMins: 15, defaultCapacity: 10, cutoffMins: 10 };
    expect(updateSlotConfigRequestSchema.safeParse(ok).success).toBe(true);
    expect(updateSlotConfigRequestSchema.safeParse({ ...ok, durationMins: 5 }).success).toBe(false);
    expect(updateSlotConfigRequestSchema.safeParse({ ...ok, durationMins: 121 }).success).toBe(
      false,
    );
    expect(updateSlotConfigRequestSchema.safeParse({ ...ok, defaultCapacity: 0 }).success).toBe(
      false,
    );
    expect(updateSlotConfigRequestSchema.safeParse({ ...ok, cutoffMins: -1 }).success).toBe(false);
    expect(updateSlotConfigRequestSchema.safeParse({ ...ok, role: 'admin' }).success).toBe(false);
  });

  it('defaults generation to two days and caps it at seven', () => {
    expect(generateSlotsRequestSchema.parse({}).days).toBe(2);
    expect(generateSlotsRequestSchema.safeParse({ days: 8 }).success).toBe(false);
    expect(generateSlotsRequestSchema.safeParse({ days: 0 }).success).toBe(false);
  });

  it('requires at least one field to patch a slot', () => {
    expect(patchSlotRequestSchema.safeParse({}).success).toBe(false);
    expect(patchSlotRequestSchema.safeParse({ capacity: 12 }).success).toBe(true);
    expect(patchSlotRequestSchema.safeParse({ status: 'closed' }).success).toBe(true);
    expect(patchSlotRequestSchema.safeParse({ status: 'paused' }).success).toBe(false);
  });
});
