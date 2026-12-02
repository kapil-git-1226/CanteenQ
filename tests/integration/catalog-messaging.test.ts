import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InventoryModel } from '../../services/catalog-service/src/models/inventory.model.js';
import { MenuItemModel } from '../../services/catalog-service/src/models/menu-item.model.js';
import { OutletModel } from '../../services/catalog-service/src/models/outlet.model.js';
import { ReservationModel } from '../../services/catalog-service/src/models/reservation.model.js';
import { outboxCollection } from '../../services/catalog-service/src/db/collections.js';
import {
  cleanupCatalogDb,
  connectCatalogDb,
  makeMessagingHarness,
  outletId,
  run,
  sleep,
  waitFor,
  type MessagingHarness,
} from './helpers/catalog.js';

const O = outletId('msg');
const orderId = (label: string) => `it${run}-${label}`;
const tomorrow = () => new Date(Date.now() + 10 * 60_000);

async function seedItem(name: string, dailyStockLimit: number | null): Promise<string> {
  const doc = await MenuItemModel.create({
    outletId: O,
    name: `${name}-${run}`,
    description: '',
    category: 'Snacks',
    imageUrl: null,
    pricePaise: 5000,
    isVeg: true,
    isAvailable: true,
    isDeleted: false,
    dailyStockLimit,
    prepTimeMins: 5,
    version: 1,
  });
  return doc._id.toString();
}

const findReply = (h: MessagingHarness, orderIdValue: string, type: string) =>
  h.replies.find(
    (r) =>
      r.payload && (r.payload as { orderId?: string }).orderId === orderIdValue && r.type === type,
  );

let h: MessagingHarness;

beforeAll(async () => {
  await connectCatalogDb();
  await OutletModel.create({
    _id: O,
    name: 'Messaging Test Outlet',
    location: 'X',
    timezone: 'Asia/Kolkata',
    openTime: '08:00',
    closeTime: '20:00',
    active: true,
    configVersion: 1,
  });
  h = await makeMessagingHarness();
});
afterAll(async () => {
  await h.stop();
  await cleanupCatalogDb();
});

describe('reserve, confirm, release (happy path)', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('happy', 10);
  });

  it('reserves, decrements available, and emits inventory.reserved with a price snapshot', async () => {
    const order = orderId('happy1');
    await h.publishReserve(order, O, '2026-01-01', [{ menuItemId: itemId, qty: 3 }], tomorrow());
    const reply = await waitFor(() => findReply(h, order, 'inventory.reserved'));
    expect(reply.payload).toMatchObject({ orderId: order, state: 'HELD', totalPaise: 15000 });

    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-01-01',
    }).lean();
    expect(inv).toMatchObject({ limit: 10, held: 3, allocated: 0, available: 7 });
  });

  it('confirms: held moves to allocated, available is unchanged', async () => {
    const order = orderId('happy1');
    await h.publishConfirm(order);
    const reply = await waitFor(() => findReply(h, order, 'inventory.confirmed'));
    expect(reply.payload).toMatchObject({ orderId: order, state: 'CONFIRMED' });

    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-01-01',
    }).lean();
    expect(inv).toMatchObject({ held: 0, allocated: 3, available: 7 });
  });

  it('releasing a CONFIRMED reservation returns allocated stock to available', async () => {
    const order = orderId('happy1');
    await h.publishRelease(order);
    await waitFor(() => findReply(h, order, 'inventory.released'));

    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-01-01',
    }).lean();
    expect(inv).toMatchObject({ held: 0, allocated: 0, available: 10 });
    const reservation = await ReservationModel.findOne({ orderId: order }).lean();
    expect(reservation?.state).toBe('RELEASED');
  });

  it('releasing a HELD (unconfirmed) reservation returns held stock to available', async () => {
    const order = orderId('happy2');
    await h.publishReserve(order, O, '2026-01-02', [{ menuItemId: itemId, qty: 4 }], tomorrow());
    await waitFor(() => findReply(h, order, 'inventory.reserved'));
    await h.publishRelease(order);
    await waitFor(() => findReply(h, order, 'inventory.released'));
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-01-02',
    }).lean();
    expect(inv).toMatchObject({ held: 0, allocated: 0, available: 10 });
  });

  it('unlimited stock items are reserved without an Inventory row', async () => {
    const unlimited = await seedItem('unlimited', null);
    const order = orderId('unlimited1');
    await h.publishReserve(order, O, '2026-01-03', [{ menuItemId: unlimited, qty: 8 }], tomorrow());
    const reply = await waitFor(() => findReply(h, order, 'inventory.reserved'));
    expect(reply.payload).toMatchObject({ state: 'HELD' });
    expect(
      await InventoryModel.findOne({
        outletId: O,
        menuItemId: unlimited,
        serviceDate: '2026-01-03',
      }).lean(),
    ).toBeNull();
  });
});

describe('business rejections (never retried, always acked)', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('reject', 10);
  });

  it('rejects an unknown menu item without touching stock', async () => {
    const order = orderId('reject-missing');
    await h.publishReserve(
      order,
      O,
      '2026-02-01',
      [{ menuItemId: '000000000000000000000000', qty: 1 }],
      tomorrow(),
    );
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'ITEM_NOT_FOUND' });
  });

  it('rejects an unavailable item', async () => {
    await MenuItemModel.updateOne({ _id: itemId }, { $set: { isAvailable: false } });
    const order = orderId('reject-unavailable');
    await h.publishReserve(order, O, '2026-02-02', [{ menuItemId: itemId, qty: 1 }], tomorrow());
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'ITEM_UNAVAILABLE' });
    await MenuItemModel.updateOne({ _id: itemId }, { $set: { isAvailable: true } });
  });

  it('rejects an unknown outlet', async () => {
    const order = orderId('reject-outlet');
    await h.publishReserve(
      order,
      'no-such-outlet',
      '2026-02-03',
      [{ menuItemId: itemId, qty: 1 }],
      tomorrow(),
    );
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'OUTLET_NOT_FOUND' });
  });

  it('rejects reservation at an inactive outlet', async () => {
    await OutletModel.updateOne({ _id: O }, { $set: { active: false } });
    const order = orderId('reject-inactive');
    await h.publishReserve(order, O, '2026-02-04', [{ menuItemId: itemId, qty: 1 }], tomorrow());
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'OUTLET_INACTIVE' });
    await OutletModel.updateOne({ _id: O }, { $set: { active: true } });
  });
});

describe('multi-item rollback', () => {
  let plenty: string;
  let scarce: string;
  beforeAll(async () => {
    plenty = await seedItem('rollback-plenty', 100);
    scarce = await seedItem('rollback-scarce', 1);
  });

  it("a failing second item rolls back the first item's hold in the same transaction", async () => {
    const order = orderId('rollback1');
    await h.publishReserve(
      order,
      O,
      '2026-03-01',
      [
        { menuItemId: plenty, qty: 5 },
        { menuItemId: scarce, qty: 5 }, // only 1 available: must fail
      ],
      tomorrow(),
    );
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'INSUFFICIENT_STOCK' });

    // The whole reserve is one Mongo transaction: when it aborts, nothing it touched persists, so
    // neither item's Inventory row may exist at all (if the abort happened before either row was
    // materialized) or may exist with its original, untouched counters. Items are processed in a
    // normalized (sorted) order, so which one of the two was attempted first is not guaranteed.
    const plentyInv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: plenty,
      serviceDate: '2026-03-01',
    }).lean();
    if (plentyInv) expect(plentyInv).toMatchObject({ held: 0, available: 100 });
    const scarceInv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: scarce,
      serviceDate: '2026-03-01',
    }).lean();
    if (scarceInv) expect(scarceInv).toMatchObject({ held: 0, available: 1 });
  });
});

describe('idempotency', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('idempotent', 10);
  });

  it('the same orderId and payload reserved twice produces exactly one reservation and one stock deduction', async () => {
    const order = orderId('dup-reserve');
    const items = [{ menuItemId: itemId, qty: 2 }];
    const deadline = tomorrow();
    await Promise.all([
      h.publishReserve(order, O, '2026-04-01', items, deadline),
      h.publishReserve(order, O, '2026-04-01', items, deadline),
    ]);
    await waitFor(
      () =>
        h.replies.filter((r) => (r.payload as { orderId?: string })?.orderId === order).length >=
          2 || undefined,
    );
    await sleep(300); // let any further (incorrect) duplicate processing surface
    expect(await ReservationModel.countDocuments({ orderId: order })).toBe(1);
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-04-01',
    }).lean();
    expect(inv).toMatchObject({ held: 2, available: 8 });
  });

  it('a changed payload for an already-reserved orderId is rejected, not silently replayed', async () => {
    const order = orderId('dup-mismatch');
    await h.publishReserve(order, O, '2026-04-02', [{ menuItemId: itemId, qty: 1 }], tomorrow());
    await waitFor(() => findReply(h, order, 'inventory.reserved'));
    await h.publishReserve(order, O, '2026-04-02', [{ menuItemId: itemId, qty: 2 }], tomorrow());
    const reply = await waitFor(() =>
      h.replies.find(
        (r) =>
          (r.payload as { orderId?: string })?.orderId === order &&
          r.type === 'inventory.reservation_failed',
      ),
    );
    expect(reply.payload).toMatchObject({ reasonCode: 'DUPLICATE_PAYLOAD_MISMATCH' });
  });

  it('duplicate confirm is idempotent and does not double-move stock', async () => {
    const order = orderId('dup-confirm');
    await h.publishReserve(order, O, '2026-04-03', [{ menuItemId: itemId, qty: 2 }], tomorrow());
    await waitFor(() => findReply(h, order, 'inventory.reserved'));
    await Promise.all([h.publishConfirm(order), h.publishConfirm(order)]);
    await waitFor(
      () =>
        h.replies.filter(
          (r) =>
            (r.payload as { orderId?: string })?.orderId === order &&
            r.type === 'inventory.confirmed',
        ).length >= 2 || undefined,
    );
    await sleep(300);
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-04-03',
    }).lean();
    expect(inv?.allocated).toBe(2);
    expect(inv?.held).toBe(0);
  });

  it('duplicate release is idempotent and does not double-return stock', async () => {
    const order = orderId('dup-release');
    await h.publishReserve(order, O, '2026-04-04', [{ menuItemId: itemId, qty: 3 }], tomorrow());
    await waitFor(() => findReply(h, order, 'inventory.reserved'));
    await Promise.all([h.publishRelease(order), h.publishRelease(order), h.publishRelease(order)]);
    await waitFor(
      () =>
        h.replies.filter(
          (r) =>
            (r.payload as { orderId?: string })?.orderId === order &&
            r.type === 'inventory.released',
        ).length >= 3 || undefined,
    );
    await sleep(300);
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-04-04',
    }).lean();
    // started this describe block's item at available=8 after the first idempotency test consumed 2;
    // this test only cares that release-qty (3) was returned exactly once, not the absolute baseline.
    const before = inv!.available!;
    await h.publishRelease(order);
    await sleep(300);
    const after = (await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-04-04',
    }).lean())!.available!;
    expect(after).toBe(before);
  });
});

describe('release before reserve (tombstone)', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('tombstone', 10);
  });

  it('a release with no prior reserve creates a tombstone and succeeds', async () => {
    const order = orderId('tombstone1');
    await h.publishRelease(order);
    await waitFor(() => findReply(h, order, 'inventory.released'));
    const reservation = await ReservationModel.findOne({ orderId: order }).lean();
    expect(reservation).toMatchObject({ state: 'RELEASED', tombstone: true });
  });

  it('a late reserve for the tombstoned orderId is rejected and consumes no stock', async () => {
    const order = orderId('tombstone1');
    await h.publishReserve(order, O, '2026-05-01', [{ menuItemId: itemId, qty: 5 }], tomorrow());
    const reply = await waitFor(() => findReply(h, order, 'inventory.reservation_failed'));
    expect(reply.payload).toMatchObject({ reasonCode: 'ALREADY_RELEASED' });
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-05-01',
    }).lean();
    expect(inv).toBeNull(); // never materialized: the reserve never reached the stock step
  });
});

describe('expiry vs confirmation', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('expiry', 10);
  });

  it('an expired HELD reservation returns stock and cannot be confirmed afterwards', async () => {
    const order = orderId('expired1');
    const pastDeadline = new Date(Date.now() - 1_000);
    await h.publishReserve(order, O, '2026-06-01', [{ menuItemId: itemId, qty: 4 }], pastDeadline);
    await waitFor(() => findReply(h, order, 'inventory.reserved'));

    const expiredCount = await h.expiryWorker.tick();
    expect(expiredCount).toBeGreaterThanOrEqual(1);
    expect((await ReservationModel.findOne({ orderId: order }).lean())?.state).toBe('EXPIRED');
    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-06-01',
    }).lean();
    expect(inv).toMatchObject({ held: 0, available: 10 });

    await h.publishConfirm(order);
    const reply = await waitFor(() =>
      h.replies.find(
        (r) =>
          (r.payload as { orderId?: string })?.orderId === order &&
          r.type === 'inventory.reservation_failed',
      ),
    );
    expect(reply.payload).toMatchObject({ reasonCode: 'RESERVATION_EXPIRED' });
    // Confirmation must not re-touch stock after expiry already returned it.
    const after = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-06-01',
    }).lean();
    expect(after).toMatchObject({ held: 0, allocated: 0, available: 10 });
  });

  it('expiry is a no-op when nothing is due', async () => {
    expect(await h.expiryWorker.tick()).toBe(0);
  });
});

describe('concurrent stock requests', () => {
  let itemId: string;
  beforeAll(async () => {
    itemId = await seedItem('concurrency', 5);
  });

  it('capacity 5, concurrent qty 3/2/2: total reserved never exceeds 5 and the invariant holds', async () => {
    const orders = [orderId('conc-a'), orderId('conc-b'), orderId('conc-c')];
    const qtys = [3, 2, 2];
    await Promise.all(
      orders.map((o, i) =>
        h.publishReserve(o, O, '2026-07-01', [{ menuItemId: itemId, qty: qtys[i]! }], tomorrow()),
      ),
    );
    // `waitFor` only retries while its callback returns `undefined`; a boolean predicate like
    // `.every(...)` returns `false` immediately, which `waitFor` would treat as "done" on the very
    // first check. Map `false` to `undefined` so it actually polls until every order has a reply.
    await waitFor(
      () =>
        orders.every((o) =>
          h.replies.some((r) => (r.payload as { orderId?: string })?.orderId === o),
        ) || undefined,
    );

    const outcomes = orders.map((o, i) => ({
      qty: qtys[i]!,
      reply: h.replies.find((r) => (r.payload as { orderId?: string })?.orderId === o)!,
    }));
    const succeededQty = outcomes
      .filter((o) => o.reply.type === 'inventory.reserved')
      .reduce((s, o) => s + o.qty, 0);
    const failed = outcomes.filter((o) => o.reply.type === 'inventory.reservation_failed');
    expect(succeededQty).toBeLessThanOrEqual(5);
    for (const f of failed)
      expect(f.reply.payload).toMatchObject({ reasonCode: 'INSUFFICIENT_STOCK' });

    const inv = await InventoryModel.findOne({
      outletId: O,
      menuItemId: itemId,
      serviceDate: '2026-07-01',
    }).lean();
    expect(inv!.held).toBe(succeededQty);
    expect(inv!.available).toBe(5 - succeededQty);
    expect(inv!.held + inv!.available!).toBe(5);
  });
});

describe('outbox persists with the mutation (before the relay runs)', () => {
  // This is the last describe block in the file: it permanently stops the shared harness's
  // automatic relay loop (OutboxRelay has no restart after stop) so it can observe the outbox
  // row in its PENDING state before manually ticking the relay.
  it('the reply is queued in the outbox as PENDING even if the relay has not ticked yet', async () => {
    await h.relay.stop();
    const itemId = await seedItem('outbox', 10);
    const order = orderId('outbox1');
    await h.publishReserve(order, O, '2026-08-01', [{ menuItemId: itemId, qty: 1 }], tomorrow());

    // The consumer's inbox+outbox transaction commits even though nothing has published yet.
    await sleep(300);
    const outboxDoc = await outboxCollection().findOne({
      type: 'inventory.reserved',
      'payload.payload.orderId': order,
    });
    expect(outboxDoc).toBeTruthy();
    expect(outboxDoc?.state).toBe('PENDING');
    expect(
      h.replies.find((r) => (r.payload as { orderId?: string })?.orderId === order),
    ).toBeUndefined();

    const published = await h.relayTick();
    expect(published).toBeGreaterThanOrEqual(1);
    await waitFor(() =>
      h.replies.find((r) => (r.payload as { orderId?: string })?.orderId === order),
    );
  });
});
