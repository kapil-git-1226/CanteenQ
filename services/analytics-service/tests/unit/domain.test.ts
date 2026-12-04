import { analyticsQuerySchema, parseMessage, rangeDays } from '@canteenq/contracts';
import { describe, expect, it } from 'vitest';
import { orderFactFrom } from '../../src/domain/facts.js';
import { rng, syntheticMessages } from '../../src/domain/synthetic.js';
import { localDate, weekdayCounts } from '../../src/services/analytics.service.js';

const at = (t: string) => `2030-06-10T${t}.000Z`;
const snapshot = (over: Record<string, unknown> = {}) => ({
  orderId: 'o1',
  userId: 'u1',
  outletId: 'main-canteen',
  slotId: 's1',
  serviceDate: '2030-06-10',
  status: 'PICKED_UP',
  tokenNumber: 7,
  totalPaise: 4000,
  items: [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 2000, qty: 2 }],
  failureReason: null,
  version: 6,
  slotStartsAt: at('06:30:00'),
  slotEndsAt: at('06:45:00'),
  paymentMethod: 'PAY_AT_COUNTER' as const,
  paymentStatus: 'PAID_AT_COUNTER',
  createdAt: at('05:50:00'),
  checkInAt: null,
  history: [
    { status: 'PENDING_CHECKOUT', at: at('05:50:00') },
    { status: 'PLACED', at: at('05:50:05') },
    { status: 'ACCEPTED', at: at('05:52:00') },
    { status: 'PREPARING', at: at('05:54:00') },
    { status: 'READY', at: at('06:04:00') },
    { status: 'PICKED_UP', at: at('06:31:00') },
  ],
  ...over,
});
const NOW = new Date('2030-06-11T00:00:00.000Z');

describe('orderFactFrom', () => {
  it('takes each timestamp from the order history', () => {
    const f = orderFactFrom(snapshot(), false, NOW);
    expect(f.placedAt?.toISOString()).toBe(at('05:50:05'));
    expect(f.readyAt?.toISOString()).toBe(at('06:04:00'));
    expect(f.pickedUpAt?.toISOString()).toBe(at('06:31:00'));
    expect(f.noShowAt).toBeNull();
    expect(f.synthetic).toBe(false);
  });

  it('keeps a check-in only when one was recorded, and never infers one', () => {
    expect(orderFactFrom(snapshot(), false, NOW).checkInAt).toBeNull();
    const withIn = orderFactFrom(snapshot({ checkInAt: at('06:25:00') }), false, NOW);
    expect(withIn.checkInAt?.toISOString()).toBe(at('06:25:00'));
  });

  it('uses the first time a status was reached when history repeats it', () => {
    const f = orderFactFrom(
      snapshot({
        history: [
          { status: 'PLACED', at: at('05:50:05') },
          { status: 'PLACED', at: at('09:00:00') },
        ],
      }),
      false,
      NOW,
    );
    expect(f.placedAt?.toISOString()).toBe(at('05:50:05'));
  });

  it('copes with events from before the extra fields existed', () => {
    const f = orderFactFrom(
      snapshot({
        slotStartsAt: undefined,
        paymentMethod: undefined,
        createdAt: undefined,
        history: undefined,
      }),
      false,
      NOW,
    );
    expect(f.slotStartsAt).toBeNull();
    expect(f.paymentMethod).toBeNull();
    expect(f.placedAt).toBeNull();
  });

  it('marks synthetic facts as such', () => {
    expect(orderFactFrom(snapshot(), true, NOW).synthetic).toBe(true);
  });
});

describe('the analytics query', () => {
  it('accepts a bounded range and defaults the data selection to all', () => {
    const q = analyticsQuerySchema.parse({ from: '2030-06-01', to: '2030-06-30' });
    expect(q.data).toBe('all');
    expect(q.limit).toBe(10);
  });

  it('rejects an inverted or oversized range, bad dates and unknown filters', () => {
    expect(() => analyticsQuerySchema.parse({ from: '2030-06-10', to: '2030-06-01' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ from: '2030-01-01', to: '2030-12-31' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ from: 'yesterday' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ $where: '1' })).toThrow();
    expect(() => analyticsQuerySchema.parse({ outletId: { $ne: '' } })).toThrow();
    expect(() => analyticsQuerySchema.parse({ limit: '500' })).toThrow();
  });

  it('counts range days inclusively', () => {
    expect(rangeDays('2030-06-01', '2030-06-01')).toBe(1);
    expect(rangeDays('2030-06-01', '2030-06-30')).toBe(30);
  });
});

describe('local dates', () => {
  it('uses the canteen time zone, not the server zone', () => {
    // 20:00 UTC on the 9th is already 01:30 on the 10th in Asia/Kolkata.
    expect(localDate(new Date('2030-06-09T20:00:00.000Z'))).toBe('2030-06-10');
    expect(localDate(new Date('2030-06-09T18:29:00.000Z'))).toBe('2030-06-09');
  });

  it('counts each weekday in a range', () => {
    // 2030-06-10 is a Monday. Ten days from it contain two Mondays and two Tuesdays and Wednesdays.
    const days = weekdayCounts('2030-06-10', '2030-06-19');
    expect(days[1]).toBe(2);
    expect(days[2]).toBe(2);
    expect(days[3]).toBe(2);
    expect(days[4]).toBe(1);
    expect(Object.values(days).reduce((a, b) => a + b, 0)).toBe(10);
  });
});

describe('synthetic history', () => {
  const opts = { outletId: 'main-canteen', endDate: '2030-06-10', days: 3, seed: 7 };

  it('is deterministic for a seed and differs for another', () => {
    const shape = (seed: number) =>
      syntheticMessages({ ...opts, seed }).map(
        (m) => `${m.type}:${m.aggregateId}:${m.aggregateVersion}`,
      );
    expect(shape(7)).toEqual(shape(7));
    expect(shape(7)).not.toEqual(shape(8));
  });

  it('only produces messages the real consumers would accept', () => {
    const messages = syntheticMessages(opts);
    expect(messages.length).toBeGreaterThan(50);
    for (const m of messages) expect(() => parseMessage(m)).not.toThrow();
  });

  it('never invents a physical wait for orders without a check-in', () => {
    const picked = syntheticMessages({ ...opts, days: 10 }).filter(
      (m) => m.type === 'order.picked_up',
    );
    const withIn = picked.filter((m) => (m.payload as { checkInAt: string | null }).checkInAt);
    expect(picked.length).toBeGreaterThan(20);
    expect(withIn.length).toBeGreaterThan(0);
    expect(withIn.length).toBeLessThan(picked.length);
  });

  it('keeps every window within capacity', () => {
    const slots = syntheticMessages(opts).filter((m) => m.type === 'slot.updated');
    for (const m of slots) {
      const p = m.payload as { booked: number; capacity: number };
      expect(p.booked).toBeLessThanOrEqual(p.capacity);
    }
  });

  it('seeds a reproducible random stream', () => {
    const a = rng(1);
    const b = rng(1);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
