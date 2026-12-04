import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { call, checkout, createFixture, login, settle, sleep, type Fixture } from './helpers.js';

/**
 * Analytics through the gateway and the real services: an order placed and then cancelled shows
 * up in the admin numbers, built from events, without anyone touching the analytics database.
 */
let admin: string;
let alice: string;
let fx: Fixture;

const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const overview = async () =>
  (
    await call(
      'GET',
      `/admin/analytics/overview?outletId=${fx.outletId}&from=${today()}&to=${fx.serviceDate}&data=real`,
      admin,
    )
  ).body.data;

/** The projection is eventually consistent, so wait (bounded) for the numbers to arrive. */
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, label: string): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() - started > 30_000) throw new Error(`analytics never showed: ${label}`);
    await sleep(500);
  }
}

beforeAll(async () => {
  admin = await login('admin@canteenq.local');
  alice = await login('student1@canteenq.local');
  fx = await createFixture(admin, 'analytics');
});

describe('analytics, end to end', () => {
  it('only an admin can read it', async () => {
    expect((await call('GET', '/admin/analytics/overview', alice)).status).toBe(403);
    expect((await call('GET', '/admin/analytics/overview', null)).status).toBe(401);
  });

  it('refuses a range over the maximum', async () => {
    const r = await call('GET', '/admin/analytics/overview?from=2020-01-01&to=2030-01-01', admin);
    expect(r.status).toBe(400);
  });

  it('shows a placed order, then its cancellation, from events', async () => {
    const before = await overview();
    expect(before.totals.orders).toBe(0);

    const placed = await checkout(alice, {
      outletId: fx.outletId,
      slotId: fx.slotIds[0]!,
      items: [{ menuItemId: fx.itemId, qty: 2 }],
    });
    expect(placed.status).toBe(202);
    const id = placed.body.data.orderId as string;
    await settle(alice, id);

    const live = await until(overview, (o) => o.totals.orders === 1, 'the placed order');
    expect(live.totals).toMatchObject({ orders: 1, active: 1, cancelled: 0 });
    expect(live.meta.containsDemoData).toBe(false);

    const cancel = await call('POST', `/orders/${id}/cancel`, alice, undefined, {
      'idempotency-key': randomUUID(),
    });
    expect(cancel.status).toBe(202);
    const after = await until(overview, (o) => o.totals.cancelled === 1, 'the cancellation');
    expect(after.totals).toMatchObject({ orders: 0, active: 0, cancelled: 1 });
    // Nothing was paid, so no revenue is reported.
    expect(after.revenue.netPaise).toBe(0);
  });

  it('says how fresh the projection is', async () => {
    const r = await call('GET', '/admin/analytics/status', admin);
    expect(r.status).toBe(200);
    expect(r.body.data.lastUpdatedAt).toBeTruthy();
    expect(r.body.data.eventsApplied).toBeGreaterThan(0);
  });
});
