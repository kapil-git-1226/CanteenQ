import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { call, checkout, createFixture, login, settle, sleep, type Fixture } from './helpers.js';

let admin: string;
let student: string;
let fx: Fixture;

const slotState = async (slotId: string) => {
  const r = await call('GET', `/outlets/${fx.outletId}/slots?date=${fx.serviceDate}`, student);
  return (r.body.data as { id: string; held: number; booked: number; remaining: number }[]).find(
    (s) => s.id === slotId,
  )!;
};

/** Reservations are released asynchronously after a failure or cancel; wait for the counters. */
async function waitForSlot(slotId: string, held: number, booked: number) {
  for (let i = 0; i < 40; i++) {
    const s = await slotState(slotId);
    if (s.held === held && s.booked === booked) return s;
    await sleep(500);
  }
  return slotState(slotId);
}

beforeAll(async () => {
  admin = await login('admin@canteenq.local');
  student = await login('student1@canteenq.local');
  fx = await createFixture(admin, 'checkout');
});

describe('checkout through the gateway', () => {
  it('recommends a bookable window without reserving a place', async () => {
    const advice = await call('POST', '/orders/pickup-recommendation', student, {
      outletId: fx.outletId,
      serviceDate: fx.serviceDate,
      items: [{ menuItemId: fx.itemId, qty: 1 }],
    });
    expect(advice.status).toBe(200);
    const slotId = advice.body.data.recommendedSlotId as string;
    expect(slotId).toMatch(/^[0-9a-f]{24}$/i);
    expect(await slotState(slotId)).toMatchObject({ held: 0, booked: 0, remaining: 10 });
  });
  it('places an order end to end with a token and a pickup code', async () => {
    const slotId = fx.slotIds[0]!;
    const res = await checkout(student, {
      outletId: fx.outletId,
      slotId,
      items: [{ menuItemId: fx.itemId, qty: 2 }],
    });
    expect(res.status).toBe(202);
    const order = await settle(student, res.body.data.orderId);
    expect(order).toMatchObject({ status: 'PLACED', totalPaise: 5000 });
    expect(order.tokenNumber).toBeGreaterThan(0);
    expect(order.pickupCode).toMatch(/^[0-9A-Z]{24}$/);
    expect(await waitForSlot(slotId, 0, 1)).toMatchObject({ held: 0, booked: 1 });

    const mine = await call('GET', '/orders/mine?limit=100', student);
    expect(mine.body.data.map((o: { id: string }) => o.id)).toContain(order.id);
  });

  it('returns the same order for a retried request with the same key', async () => {
    const key = randomUUID();
    const body = {
      outletId: fx.outletId,
      slotId: fx.slotIds[1]!,
      items: [{ menuItemId: fx.itemId, qty: 1 }],
    };
    const [a, b] = await Promise.all([checkout(student, body, key), checkout(student, body, key)]);
    expect(a.body.data.orderId).toBe(b.body.data.orderId);
    expect((await settle(student, a.body.data.orderId)).status).toBe('PLACED');
  });

  it('fails on insufficient stock and gives the pickup window back', async () => {
    const slotId = fx.slotIds[3] ?? fx.slotIds[2]!;
    const res = await checkout(student, {
      outletId: fx.outletId,
      slotId,
      items: [{ menuItemId: fx.limitedItemId, qty: 6 }],
    });
    const order = await settle(student, res.body.data.orderId);
    expect(order).toMatchObject({ status: 'FAILED', failureReason: 'INSUFFICIENT_STOCK' });
    expect(order.tokenNumber).toBeNull();
    expect(await waitForSlot(slotId, 0, 0)).toMatchObject({ held: 0, booked: 0, remaining: 10 });
  });

  it('cancels a placed order and releases the window', async () => {
    const slotId = fx.slotIds[4] ?? fx.slotIds[2]!;
    const res = await checkout(student, {
      outletId: fx.outletId,
      slotId,
      items: [{ menuItemId: fx.itemId, qty: 1 }],
    });
    const placed = await settle(student, res.body.data.orderId);
    expect(placed.status).toBe('PLACED');
    const cancel = await call('POST', `/orders/${placed.id}/cancel`, student);
    expect(cancel.status).toBe(202);
    const done = await settle(student, placed.id);
    expect(done.status).toBe('CANCELLED');
    expect(done.pickupCode).toBeNull();
    expect(await waitForSlot(slotId, 0, 0)).toMatchObject({ held: 0, booked: 0 });
  });
});

describe('capacity under load', () => {
  it('places exactly the window capacity out of 50 concurrent checkouts', async () => {
    const slotId = fx.slotIds[2]!;
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        checkout(student, {
          outletId: fx.outletId,
          slotId,
          items: [{ menuItemId: fx.itemId, qty: 1 }],
        }),
      ),
    );
    // The advisory slot read may already see the window as full and refuse early (409). Every
    // request is either accepted or refused for exactly that reason; none is lost.
    const accepted = results.filter((r) => r.status === 202);
    const refused = results.filter((r) => r.status !== 202);
    expect(refused.every((r) => r.status === 409 && r.body.error.details.reason === 'FULL')).toBe(
      true,
    );
    expect(accepted.length).toBeGreaterThanOrEqual(10);
    const ids = new Set(accepted.map((r) => r.body.data.orderId as string));
    expect(ids.size).toBe(accepted.length);

    // One list request per poll keeps this well inside the gateway rate limit.
    let mine: {
      id: string;
      status: string;
      tokenNumber: number | null;
      failureReason: string | null;
    }[] = [];
    for (let i = 0; i < 90; i++) {
      const r = await call('GET', '/orders/mine?limit=100', student);
      mine = (r.body.data as typeof mine).filter((o) => ids.has(o.id));
      if (
        mine.length === ids.size &&
        mine.every((o) => o.status === 'PLACED' || o.status === 'FAILED')
      )
        break;
      await sleep(1_000);
    }
    const placed = mine.filter((o) => o.status === 'PLACED');
    const failed = mine.filter((o) => o.status === 'FAILED');
    expect(placed).toHaveLength(10);
    expect(failed).toHaveLength(accepted.length - 10);
    expect(new Set(failed.map((o) => o.failureReason))).toEqual(new Set(['SLOT_FULL']));
    const tokens = placed.map((o) => o.tokenNumber!).sort((a, b) => a - b);
    expect(new Set(tokens).size).toBe(10);
    expect(await waitForSlot(slotId, 0, 10)).toMatchObject({ held: 0, booked: 10, remaining: 0 });
  });
});
