import { createHash, randomUUID } from 'node:crypto';
import type { Message } from '@canteenq/contracts';

/**
 * Deterministic synthetic history for the demo dashboard (planning section 9). It produces the
 * same domain events the real services publish, so the projection that builds charts from it is
 * the same code path as for real orders. Everything it makes is flagged `synthetic` when applied,
 * and the dashboard says so. Nothing here is measured data.
 */
export interface SyntheticOptions {
  outletId: string;
  /** Last service date to generate, inclusive (YYYY-MM-DD, local). */
  endDate: string;
  days: number;
  seed: number;
  /** Orders attempted on a busy weekday; quieter days scale down. */
  ordersPerDay?: number;
}

/** A small, fast, seedable generator (mulberry32). Same seed, same history. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MENU = [
  { id: 'demo-samosa', name: 'Samosa (2 pc)', pricePaise: 2000 },
  { id: 'demo-vada-pav', name: 'Vada Pav', pricePaise: 1500 },
  { id: 'demo-masala-dosa', name: 'Masala Dosa', pricePaise: 5500 },
  { id: 'demo-chole-bhature', name: 'Chole Bhature', pricePaise: 6500 },
  { id: 'demo-paneer-roll', name: 'Paneer Roll', pricePaise: 6000 },
  { id: 'demo-veg-thali', name: 'Veg Thali', pricePaise: 9000 },
  { id: 'demo-masala-chai', name: 'Masala Chai', pricePaise: 1200 },
  { id: 'demo-cold-coffee', name: 'Cold Coffee', pricePaise: 4000 },
];

/** Relative demand by local hour of the pickup window: breakfast, lunch and evening peaks. */
const HOUR_WEIGHT: Record<number, number> = {
  8: 3,
  9: 5,
  10: 3,
  11: 3,
  12: 7,
  13: 9,
  14: 5,
  15: 2,
  16: 4,
  17: 6,
  18: 3,
  19: 1,
};
const SLOT_MINUTES = [0, 15, 30, 45];
const SLOT_CAPACITY = 10;
const IST_OFFSET_MS = 5.5 * 3_600_000;

const hex24 = (prefix: string, label: string): string =>
  prefix + createHash('sha1').update(label).digest('hex').slice(0, 22);

/** Local date and clock time in Asia/Kolkata to the matching UTC instant. */
const localToUtc = (date: string, hour: number, minute: number): Date =>
  new Date(Date.parse(`${date}T00:00:00Z`) + (hour * 60 + minute) * 60_000 - IST_OFFSET_MS);

const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

function pickWeighted(r: () => number): number {
  const entries = Object.entries(HOUR_WEIGHT).map(([h, w]) => [Number(h), w] as const);
  const total = entries.reduce((t, [, w]) => t + w, 0);
  let x = r() * total;
  for (const [h, w] of entries) {
    x -= w;
    if (x <= 0) return h;
  }
  return 13;
}

const envelope = (
  type: Message['type'],
  aggregateId: string,
  version: number,
  occurredAt: Date,
  payload: unknown,
): Message =>
  ({
    messageId: randomUUID(),
    kind: 'event',
    type,
    version: 1,
    occurredAt: occurredAt.toISOString(),
    producer: 'synthetic-seed',
    correlationId: aggregateId,
    aggregateId,
    aggregateVersion: version,
    payload,
  }) as Message;

interface Step {
  status: string;
  at: Date;
}

/** Everything the services would publish for the synthetic orders of one service date. */
function dayMessages(date: string, o: SyntheticOptions, r: () => number): Message[] {
  const out: Message[] = [];
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const factor = weekday === 0 ? 0.35 : weekday === 6 ? 0.6 : 1;
  const wanted = Math.round((o.ordersPerDay ?? 70) * factor * (0.85 + r() * 0.3));
  const booked = new Map<string, number>();
  const slotIds = new Map<string, string>();

  for (let i = 0; i < wanted; i += 1) {
    const hour = pickWeighted(r);
    const minute = SLOT_MINUTES[Math.floor(r() * SLOT_MINUTES.length)]!;
    const slotKey = `${date}-${hour}-${minute}`;
    if ((booked.get(slotKey) ?? 0) >= SLOT_CAPACITY) continue; // that window is full
    const slotId = slotIds.get(slotKey) ?? hex24('d1', `${o.outletId}-${slotKey}`);
    slotIds.set(slotKey, slotId);

    const slotStart = localToUtc(date, hour, minute);
    const slotEnd = new Date(slotStart.getTime() + 15 * 60_000);
    const orderId = hex24('d0', `${o.outletId}-${date}-${i}`);
    const created = new Date(slotStart.getTime() - (20 + Math.floor(r() * 70)) * 60_000);
    const lines = 1 + Math.floor(r() * 3);
    const chosen = new Set<number>();
    while (chosen.size < lines) chosen.add(Math.floor(r() * MENU.length));
    const items = [...chosen].map((idx) => ({
      menuItemId: MENU[idx]!.id,
      name: MENU[idx]!.name,
      pricePaise: MENU[idx]!.pricePaise,
      qty: 1 + Math.floor(r() * 2),
    }));
    const total = items.reduce((t, it) => t + it.pricePaise * it.qty, 0);
    const online = r() < 0.35;
    const method = online ? 'ONLINE' : 'PAY_AT_COUNTER';

    const outcome = r();
    const history: Step[] = [{ status: 'PENDING_CHECKOUT', at: created }];
    const snapshot = (status: string, version: number, over: Record<string, unknown> = {}) => ({
      orderId,
      userId: 'synthetic',
      outletId: o.outletId,
      slotId,
      serviceDate: date,
      status,
      tokenNumber: status === 'FAILED' ? null : (i % 99) + 1,
      totalPaise: total,
      items,
      failureReason: status === 'FAILED' ? 'SLOT_FULL' : null,
      version,
      slotStartsAt: slotStart.toISOString(),
      slotEndsAt: slotEnd.toISOString(),
      paymentMethod: method,
      paymentStatus: online ? 'CAPTURED' : 'PAY_AT_COUNTER',
      createdAt: created.toISOString(),
      checkInAt: null,
      history: history.map((h) => ({ status: h.status, at: h.at.toISOString() })),
      ...over,
    });
    const step = (status: string, at: Date) => history.push({ status, at });
    const emit = (type: Message['type'], status: string, version: number, at: Date, over = {}) =>
      out.push(envelope(type, orderId, version, at, snapshot(status, version, over)));

    if (outcome < 0.04) {
      const failedAt = new Date(created.getTime() + 20_000);
      step('COMPENSATING', new Date(created.getTime() + 10_000));
      step('FAILED', failedAt);
      emit('order.failed', 'FAILED', 3, failedAt, {
        paymentStatus: online ? 'PENDING' : 'PAY_AT_COUNTER',
      });
      continue;
    }

    const placedAt = new Date(created.getTime() + 8_000);
    if (online) {
      out.push(
        envelope('payment.captured', orderId, 1, placedAt, {
          orderId,
          attemptId: hex24('d2', orderId),
          attemptNo: 1,
          amountPaise: total,
          state: 'CAPTURED',
          outletId: o.outletId,
        }),
      );
    }
    step('PLACED', placedAt);
    booked.set(slotKey, (booked.get(slotKey) ?? 0) + 1);
    emit('order.confirmed', 'PLACED', 2, placedAt);

    if (outcome < 0.09) {
      const cancelledAt = new Date(placedAt.getTime() + 5 * 60_000);
      step('CANCELLED', cancelledAt);
      booked.set(slotKey, (booked.get(slotKey) ?? 1) - 1);
      emit('order.cancelled', 'CANCELLED', 3, cancelledAt, {
        paymentStatus: online ? 'REFUNDED' : 'PAY_AT_COUNTER',
      });
      if (online) {
        out.push(
          envelope('payment.refunded', orderId, 1, cancelledAt, {
            orderId,
            refundId: hex24('d3', orderId),
            amountPaise: total,
            state: 'REFUNDED',
          }),
        );
      }
      continue;
    }

    const acceptedAt = new Date(placedAt.getTime() + (1 + Math.floor(r() * 3)) * 60_000);
    const preparingAt = new Date(acceptedAt.getTime() + 2 * 60_000);
    const readyAt = new Date(preparingAt.getTime() + (5 + Math.floor(r() * 11)) * 60_000);
    step('ACCEPTED', acceptedAt);
    emit('order.accepted', 'ACCEPTED', 3, acceptedAt);
    step('PREPARING', preparingAt);
    emit('order.preparing', 'PREPARING', 4, preparingAt);
    step('READY', readyAt);
    emit('order.ready', 'READY', 5, readyAt);

    if (outcome < 0.17) {
      const noShowAt = new Date(slotEnd.getTime() + 15 * 60_000);
      step('NO_SHOW', noShowAt);
      emit('order.no_show', 'NO_SHOW', 6, noShowAt);
      continue;
    }
    const pickedUpAt = new Date(
      Math.max(readyAt.getTime(), slotStart.getTime()) + Math.floor(r() * 10) * 60_000,
    );
    // Only some students tap "I am here"; the rest simply have no recorded arrival.
    const checkIn =
      r() < 0.45 ? new Date(pickedUpAt.getTime() - (1 + Math.floor(r() * 6)) * 60_000) : null;
    step('PICKED_UP', pickedUpAt);
    emit('order.picked_up', 'PICKED_UP', 6, pickedUpAt, {
      checkInAt: checkIn ? checkIn.toISOString() : null,
      paymentStatus: online ? 'CAPTURED' : 'PAID_AT_COUNTER',
    });
  }

  for (const [slotKey, count] of booked) {
    const slotId = slotIds.get(slotKey)!;
    const [hour, minute] = slotKey.split('-').slice(-2).map(Number) as [number, number];
    const startsAt = localToUtc(date, hour, minute);
    out.push(
      envelope('slot.updated', slotId, count + 1, new Date(startsAt.getTime() - 3_600_000), {
        slotId,
        outletId: o.outletId,
        serviceDate: date,
        capacity: SLOT_CAPACITY,
        held: 0,
        booked: count,
        status: 'open',
        version: count + 1,
      }),
    );
  }
  return out;
}

/** The whole synthetic history, oldest day first, as the events the services would have sent. */
export function syntheticMessages(o: SyntheticOptions): Message[] {
  const r = rng(o.seed);
  const out: Message[] = [];
  for (let d = o.days - 1; d >= 0; d -= 1) out.push(...dayMessages(addDays(o.endDate, -d), o, r));
  return out;
}
