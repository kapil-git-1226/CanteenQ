import type { OrderSnapshot } from '@canteenq/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CheckpointModel,
  OrderFactModel,
  PaymentFactModel,
  SlotFactModel,
} from '../../services/analytics-service/src/models/facts.model.js';
import {
  RebuildService,
  type Page,
  type PaymentSnapshot,
  type SnapshotSource,
} from '../../services/analytics-service/src/services/rebuild.service.js';
import type { SlotSnapshot } from '../../services/analytics-service/src/services/projector.service.js';
import {
  NOW,
  at,
  cleanupAnalyticsDb,
  connectAnalyticsDb,
  makeAnalyticsHarness,
  newId,
  orderMessage,
  outletOf,
  type AnalyticsHarness,
} from './helpers/analytics.js';

const R = outletOf('rb');
const OTHER = outletOf('rbother');
const DATE = '2030-06-10';

let h: AnalyticsHarness;
beforeAll(async () => {
  await connectAnalyticsDb();
  h = await makeAnalyticsHarness();
});
afterAll(cleanupAnalyticsDb);

/** The owners' side: the truth a rebuild must converge on. Paged by position, like a cursor. */
class FakeOwners implements SnapshotSource {
  orderRows: OrderSnapshot[] = [];
  slotRows: SlotSnapshot[] = [];
  paymentRows: PaymentSnapshot[] = [];
  calls: Array<{ kind: string; after: string | null }> = [];
  failOrdersOnce: string | null = null;

  private page<T>(kind: string, rows: T[], after: string | null, limit: number): Page<T> {
    this.calls.push({ kind, after });
    if (kind === 'orders' && this.failOrdersOnce !== null && after === this.failOrdersOnce) {
      this.failOrdersOnce = null;
      throw new Error('order service unavailable');
    }
    const start = after === null ? 0 : Number(after);
    const items = rows.slice(start, start + limit);
    return { items, next: start + limit < rows.length ? String(start + limit) : null };
  }
  orders = async (after: string | null, limit: number) =>
    this.page('orders', this.orderRows, after, limit);
  slots = async (after: string | null, limit: number) =>
    this.page('slots', this.slotRows, after, limit);
  payments = async (after: string | null, limit: number) =>
    this.page('payments', this.paymentRows, after, limit);
}

/** An owner snapshot, built exactly as the live event would carry it. */
function snapshotOf(
  id: string,
  version: number,
  status: string,
  over: { outletId?: string; total?: number } = {},
): OrderSnapshot {
  const m = orderMessage({
    id,
    outletId: over.outletId ?? R,
    date: DATE,
    slotStart: at(DATE, '06:30:00'),
    status,
    version,
    total: over.total ?? 3000,
    steps: [['PLACED', at(DATE, '05:00:05')]],
  });
  return m.payload as OrderSnapshot;
}

describe('rebuilding the projection from the owners', () => {
  let owners: FakeOwners;
  let o1: string;
  let o2: string;
  let o3: string;
  let ghost: string;
  let foreign: string;

  beforeEach(async () => {
    await OrderFactModel.deleteMany({ outletId: { $in: [R, OTHER] } });
    await SlotFactModel.deleteMany({ outletId: { $in: [R, OTHER] } });
    await CheckpointModel.deleteMany({});
    o1 = newId();
    o2 = newId();
    o3 = newId();
    ghost = newId();
    foreign = newId();
    const slotId = newId('slot');
    owners = new FakeOwners();
    owners.orderRows = [
      snapshotOf(o1, 6, 'PICKED_UP'),
      snapshotOf(o2, 2, 'PLACED'),
      snapshotOf(o3, 3, 'ACCEPTED'),
    ];
    owners.slotRows = [
      {
        slotId,
        outletId: R,
        serviceDate: DATE,
        capacity: 10,
        held: 0,
        booked: 3,
        status: 'open',
        version: 4,
      },
    ];
    owners.paymentRows = [
      { orderId: o2, outletId: R, attemptId: 'a2', capturedPaise: 2000, refundedPaise: 2000 },
    ];
    // What the projection holds now: o1 behind, o2 never seen, o3 ahead of the owner, a ghost, and
    // another outlet's order that a scoped rebuild must leave alone.
    for (const m of [
      orderMessage({
        id: o1,
        outletId: R,
        date: DATE,
        slotStart: at(DATE, '06:30:00'),
        status: 'ACCEPTED',
        version: 4,
      }),
      orderMessage({
        id: o3,
        outletId: R,
        date: DATE,
        slotStart: at(DATE, '06:30:00'),
        status: 'READY',
        version: 5,
      }),
      orderMessage({
        id: ghost,
        outletId: R,
        date: DATE,
        slotStart: at(DATE, '06:30:00'),
        status: 'PLACED',
        version: 2,
      }),
      orderMessage({
        id: foreign,
        outletId: OTHER,
        date: DATE,
        slotStart: at(DATE, '06:30:00'),
        status: 'PLACED',
        version: 2,
      }),
    ]) {
      await h.projector.applyMessage(m);
    }
  });

  const fact = (id: string) => OrderFactModel.findOne({ orderId: id }).lean();
  const service = (pageSize = 2) => new RebuildService(owners, h.projector, () => NOW, pageSize);

  it('brings missed and behind facts up to the owner, and never lowers a newer one', async () => {
    const report = await service().run();
    expect(await fact(o1)).toMatchObject({ status: 'PICKED_UP', version: 6 }); // was behind
    expect(await fact(o2)).toMatchObject({ status: 'PLACED', version: 2 }); // was missing
    expect(await fact(o3)).toMatchObject({ status: 'READY', version: 5 }); // newer than the owner: kept
    expect(report.orders.read).toBe(3);
    expect(report.orders.applied).toBe(2);
    // A fact the owner no longer has is not removed without a reset.
    expect(await fact(ghost)).not.toBeNull();
  });

  it('with a reset it converges exactly on the owners, scoped to one outlet', async () => {
    await service().run({ reset: true, outletId: R });
    expect(await fact(ghost)).toBeNull();
    expect(await fact(o3)).toMatchObject({ status: 'ACCEPTED', version: 3 });
    expect(await fact(o1)).toMatchObject({ status: 'PICKED_UP', version: 6 });
    expect(await fact(o2)).toMatchObject({ status: 'PLACED', version: 2 });
    // Another outlet's facts were not touched.
    expect(await fact(foreign)).toMatchObject({ outletId: OTHER });
    const ids = (await OrderFactModel.find({ outletId: R }).lean()).map((f) => f.orderId).sort();
    expect(ids).toEqual([o1, o2, o3].sort());
  });

  it('rebuilds slots and payments, with refunds', async () => {
    await service().run({ reset: true, outletId: R });
    expect(await SlotFactModel.findOne({ outletId: R }).lean()).toMatchObject({
      booked: 3,
      capacity: 10,
      version: 4,
    });
    expect(await PaymentFactModel.findOne({ orderId: o2 }).lean()).toMatchObject({
      capturedPaise: 2000,
      refundedPaise: 2000,
    });
  });

  it('keeps the labelled demo history through a reset', async () => {
    const demo = newId();
    await h.projector.applyMessage(
      orderMessage({
        id: demo,
        outletId: R,
        date: DATE,
        slotStart: at(DATE, '06:30:00'),
        status: 'PLACED',
        version: 2,
      }),
      { synthetic: true },
    );
    await service().run({ reset: true, outletId: R });
    expect(await fact(demo)).toMatchObject({ synthetic: true });
  });

  it('reads in pages and matches a rebuild done in one page', async () => {
    await service(2).run({ reset: true, outletId: R });
    const paged = owners.calls.filter((c) => c.kind === 'orders');
    expect(paged.length).toBe(2); // three orders, two per page
    const a = (await OrderFactModel.find({ outletId: R }).lean()).map((f) => [
      f.orderId,
      f.version,
    ]);
    await service(100).run({ reset: true, outletId: R });
    const b = (await OrderFactModel.find({ outletId: R }).lean()).map((f) => [
      f.orderId,
      f.version,
    ]);
    expect(a.sort()).toEqual(b.sort());
  });

  it('resumes from its checkpoint after an interruption instead of starting over', async () => {
    owners.failOrdersOnce = '2'; // the second page fails
    await expect(service(2).run({ reset: true, outletId: R })).rejects.toThrow(/unavailable/);
    expect(await CheckpointModel.findById('orders').lean()).toMatchObject({ after: '2' });
    owners.calls = [];
    await service(2).run({ resume: true });
    const orderCalls = owners.calls.filter((c) => c.kind === 'orders');
    expect(orderCalls.map((c) => c.after)).toEqual(['2']); // the first page was not read again
    expect(await fact(o3)).not.toBeNull();
  });

  it('is repeatable: a second rebuild changes nothing', async () => {
    await service().run({ reset: true, outletId: R });
    const again = await service().run({ outletId: R });
    expect(again.orders.applied).toBe(0);
    expect(again.slots.applied).toBe(0);
  });
});
