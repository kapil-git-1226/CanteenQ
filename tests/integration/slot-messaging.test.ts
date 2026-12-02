import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outboxCollection } from '../../services/slot-service/src/db/collections.js';
import { SlotReservationModel } from '../../services/slot-service/src/models/slot-reservation.model.js';
import { SlotModel } from '../../services/slot-service/src/models/slot.model.js';
import {
  FIXED_DATE,
  FIXED_NOW,
  catalogOutlet,
  cleanupSlotDb,
  connectSlotDb,
  makeSlotHarness,
  makeSlotMessagingHarness,
  outletId,
  run,
  sleep,
  waitFor,
  type SlotHarness,
  type SlotMessagingHarness,
} from './helpers/slot.js';

const O = outletId('msg');
const orderId = (label: string) => `it${run}-${label}`;
const deadline = (ms = 10 * 60_000) => new Date(FIXED_NOW.getTime() + ms);

let h: SlotHarness;
let mh: SlotMessagingHarness;
let slotIds: string[] = [];

const slotRow = (id: string) => SlotModel.findById(id).lean();
const replies = (order: string, type: string) =>
  mh.replies.filter(
    (r) => (r.payload as { orderId?: string }).orderId === order && r.type === type,
  );
const reply = (order: string, type: string) => replies(order, type)[0];
const waitReply = (order: string, type: string) => waitFor(() => reply(order, type));
const until = (cond: () => boolean) => waitFor(() => (cond() ? true : undefined));

beforeAll(async () => {
  await connectSlotDb();
  h = await makeSlotHarness();
  // 08:00-12:00 in 15 minute windows is 16 slots, capacity 10, cutoff 10 minutes.
  await h.seedOutlet(O, { closeTime: '12:00' });
  await h.services.schedule.generate(O, 1);
  slotIds = (await h.services.slotRepo.listForDate(O, FIXED_DATE)).map((s) => s._id.toString());
  mh = await makeSlotMessagingHarness(h);
});
afterAll(async () => {
  h.setNow(FIXED_NOW);
  await mh.stop();
  await cleanupSlotDb();
});

describe('reserve, confirm, release', () => {
  it('holds a place, then confirms it: held moves to booked', async () => {
    const order = orderId('happy1');
    const slot = slotIds[0]!;
    await mh.publishReserve(order, O, slot, deadline());
    const reserved = await waitReply(order, 'slot.reserved');
    expect(reserved.payload).toMatchObject({
      orderId: order,
      slotId: slot,
      outletId: O,
      serviceDate: FIXED_DATE,
      state: 'HELD',
      startsAt: '2030-06-10T02:30:00.000Z',
    });
    expect(await slotRow(slot)).toMatchObject({ held: 1, booked: 0 });

    await mh.publishConfirm(order);
    await waitReply(order, 'slot.confirmed');
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 1 });
    expect((await SlotReservationModel.findOne({ orderId: order }).lean())?.state).toBe(
      'CONFIRMED',
    );
  });

  it('announces every counter change with slot.updated', async () => {
    const slot = slotIds[0]!;
    await until(() =>
      mh.replies.some(
        (r) =>
          r.type === 'slot.updated' &&
          (r.payload as { slotId?: string; booked?: number }).slotId === slot &&
          (r.payload as { booked?: number }).booked === 1,
      ),
    );
  });

  it('releasing a confirmed place before the cutoff returns it to the pool', async () => {
    const order = orderId('happy1');
    const slot = slotIds[0]!;
    await mh.publishRelease(order);
    await waitReply(order, 'slot.released');
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0, cancelledAfterCutoff: 0 });
    expect((await SlotReservationModel.findOne({ orderId: order }).lean())?.state).toBe('RELEASED');
  });

  it('releasing an unconfirmed hold returns the held place', async () => {
    const order = orderId('happy2');
    const slot = slotIds[1]!;
    await mh.publishReserve(order, O, slot, deadline());
    await waitReply(order, 'slot.reserved');
    await mh.publishRelease(order);
    await waitReply(order, 'slot.released');
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0 });
  });

  it('after the cutoff a cancellation keeps the occupancy as history and counts it separately', async () => {
    const order = orderId('late1');
    const slot = slotIds[2]!;
    await mh.publishReserve(order, O, slot, deadline());
    await waitReply(order, 'slot.reserved');
    await mh.publishConfirm(order);
    await waitReply(order, 'slot.confirmed');

    const startsAt = (await slotRow(slot))!.startsAt;
    h.setNow(new Date(startsAt.getTime() - 5 * 60_000)); // inside the 10 minute cutoff
    try {
      await mh.publishRelease(order);
      await waitReply(order, 'slot.released');
    } finally {
      h.setNow(FIXED_NOW);
    }
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 1, cancelledAfterCutoff: 1 });
  });
});

describe('business rejections (acked, never retried)', () => {
  const rejected = async (order: string, reasonCode: string) => {
    const r = await waitReply(order, 'slot.reservation_failed');
    expect(r.payload).toMatchObject({ orderId: order, reasonCode });
    expect(await SlotReservationModel.countDocuments({ orderId: order })).toBe(0);
  };

  it('rejects an unknown slot, and a slot that belongs to another outlet', async () => {
    const a = orderId('rej-unknown');
    await mh.publishReserve(a, O, 'f'.repeat(24), deadline());
    await rejected(a, 'SLOT_NOT_FOUND');

    const other = outletId('msg-other');
    await h.seedOutlet(other);
    const b = orderId('rej-otheroutlet');
    await mh.publishReserve(b, other, slotIds[3]!, deadline());
    await rejected(b, 'SLOT_NOT_FOUND');
    expect(await slotRow(slotIds[3]!)).toMatchObject({ held: 0 });
  });

  it('rejects a malformed slot id the same way', async () => {
    const order = orderId('rej-badid');
    await mh.publishReserve(order, O, 'not-an-object-id', deadline());
    await rejected(order, 'SLOT_NOT_FOUND');
  });

  it('rejects a full slot and leaves the counters alone', async () => {
    const slot = slotIds[4]!;
    await h.services.schedule.patchSlot(slot, { capacity: 1 });
    const first = orderId('rej-full-1');
    await mh.publishReserve(first, O, slot, deadline());
    await waitReply(first, 'slot.reserved');
    const second = orderId('rej-full-2');
    await mh.publishReserve(second, O, slot, deadline());
    await rejected(second, 'SLOT_FULL');
    expect(await slotRow(slot)).toMatchObject({ held: 1, booked: 0, capacity: 1 });
  });

  it('rejects a closed slot', async () => {
    const slot = slotIds[5]!;
    await h.services.schedule.patchSlot(slot, { status: 'closed' });
    const order = orderId('rej-closed');
    await mh.publishReserve(order, O, slot, deadline());
    await rejected(order, 'SLOT_CLOSED');
  });

  it('rejects at the cutoff boundary and accepts one millisecond before it', async () => {
    const slot = slotIds[6]!;
    const startsAt = (await slotRow(slot))!.startsAt;
    const cutoffMs = 10 * 60_000;
    try {
      h.setNow(new Date(startsAt.getTime() - cutoffMs)); // exactly at the line: closed
      const at = orderId('rej-cutoff-at');
      await mh.publishReserve(at, O, slot, new Date(startsAt.getTime()));
      await rejected(at, 'SLOT_CUTOFF_PASSED');

      h.setNow(new Date(startsAt.getTime() - cutoffMs - 1)); // one millisecond earlier: open
      const before = orderId('rej-cutoff-before');
      await mh.publishReserve(before, O, slot, new Date(startsAt.getTime()));
      await waitReply(before, 'slot.reserved');
    } finally {
      h.setNow(FIXED_NOW);
    }
  });

  it('rejects an unknown outlet and an inactive outlet', async () => {
    const ghost = orderId('rej-ghost');
    await mh.publishReserve(ghost, outletId('nowhere'), slotIds[7]!, deadline());
    await rejected(ghost, 'OUTLET_NOT_FOUND');

    const inactive = outletId('msg-off');
    await h.seedOutlet(inactive);
    await h.services.schedule.generate(inactive, 1);
    const offSlot = (
      await h.services.slotRepo.listForDate(inactive, FIXED_DATE)
    )[0]!._id.toString();
    h.catalog.set(inactive, catalogOutlet(inactive, { configVersion: 2, active: false }));
    await h.services.projection.refresh(inactive);
    const order = orderId('rej-inactive');
    await mh.publishReserve(order, inactive, offSlot, deadline());
    await rejected(order, 'OUTLET_INACTIVE');
    expect(await slotRow(offSlot)).toMatchObject({ held: 0 });
  });

  it('rejects a reservation whose deadline has already passed', async () => {
    const order = orderId('rej-late');
    await mh.publishReserve(order, O, slotIds[7]!, new Date(FIXED_NOW.getTime() - 1_000));
    await rejected(order, 'RESERVATION_EXPIRED');
    expect(await slotRow(slotIds[7]!)).toMatchObject({ held: 0 });
  });

  it('rejects a confirm for an order that was never reserved', async () => {
    const order = orderId('rej-noconfirm');
    await mh.publishConfirm(order);
    const r = await waitReply(order, 'slot.reservation_failed');
    expect(r.payload).toMatchObject({ reasonCode: 'RESERVATION_NOT_FOUND' });
  });
});

describe('idempotency', () => {
  it('the same order and slot reserved twice makes one reservation and one hold', async () => {
    const order = orderId('dup-reserve');
    const slot = slotIds[8]!;
    await Promise.all([
      mh.publishReserve(order, O, slot, deadline()),
      mh.publishReserve(order, O, slot, deadline()),
    ]);
    await until(() => replies(order, 'slot.reserved').length >= 2);
    await sleep(300);
    expect(await SlotReservationModel.countDocuments({ orderId: order })).toBe(1);
    expect(await slotRow(slot)).toMatchObject({ held: 1, booked: 0 });
  });

  it('reusing an order id for a different slot is rejected, not silently replayed', async () => {
    const order = orderId('dup-mismatch');
    await mh.publishReserve(order, O, slotIds[9]!, deadline());
    await waitReply(order, 'slot.reserved');
    await mh.publishReserve(order, O, slotIds[10]!, deadline());
    const r = await waitReply(order, 'slot.reservation_failed');
    expect(r.payload).toMatchObject({ reasonCode: 'DUPLICATE_PAYLOAD_MISMATCH' });
    expect(await slotRow(slotIds[10]!)).toMatchObject({ held: 0 });
  });

  it('a duplicate confirm moves the place once', async () => {
    const order = orderId('dup-confirm');
    const slot = slotIds[11]!;
    await mh.publishReserve(order, O, slot, deadline());
    await waitReply(order, 'slot.reserved');
    await Promise.all([mh.publishConfirm(order), mh.publishConfirm(order)]);
    await until(() => replies(order, 'slot.confirmed').length >= 2);
    await sleep(300);
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 1 });
  });

  it('duplicate releases return the place exactly once', async () => {
    const order = orderId('dup-release');
    const slot = slotIds[12]!;
    await mh.publishReserve(order, O, slot, deadline());
    await waitReply(order, 'slot.reserved');
    await Promise.all([
      mh.publishRelease(order),
      mh.publishRelease(order),
      mh.publishRelease(order),
    ]);
    await until(() => replies(order, 'slot.released').length >= 3);
    await sleep(300);
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0 });
  });
});

describe('release before reserve (tombstone)', () => {
  it('a release with no reservation leaves a tombstone, and a late reserve or confirm is refused', async () => {
    const order = orderId('tomb1');
    const slot = slotIds[13]!;
    await mh.publishRelease(order);
    await waitReply(order, 'slot.released');
    expect(await SlotReservationModel.findOne({ orderId: order }).lean()).toMatchObject({
      state: 'RELEASED',
      tombstone: true,
    });

    await mh.publishReserve(order, O, slot, deadline());
    expect((await waitReply(order, 'slot.reservation_failed')).payload).toMatchObject({
      reasonCode: 'ALREADY_RELEASED',
    });
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0 });

    await mh.publishConfirm(order);
    await until(() => replies(order, 'slot.reservation_failed').length >= 2);
    expect(replies(order, 'slot.reservation_failed')[1]!.payload).toMatchObject({
      reasonCode: 'ALREADY_RELEASED',
    });
  });
});

describe('expiry versus confirmation', () => {
  it('a hold past its deadline cannot be confirmed, and the worker then returns the place', async () => {
    const order = orderId('exp1');
    const slot = slotIds[14]!;
    await mh.publishReserve(order, O, slot, deadline(30_000));
    await waitReply(order, 'slot.reserved');
    expect(await slotRow(slot)).toMatchObject({ held: 1 });

    try {
      h.setNow(new Date(FIXED_NOW.getTime() + 60_000)); // 30s past the deadline, still before the slot
      await mh.publishConfirm(order);
      expect((await waitReply(order, 'slot.reservation_failed')).payload).toMatchObject({
        reasonCode: 'RESERVATION_EXPIRED',
      });
      // Refused, so nothing moved: the place is still held until the worker expires it.
      expect(await slotRow(slot)).toMatchObject({ held: 1, booked: 0 });

      expect(await mh.expiryWorker.tick()).toBeGreaterThanOrEqual(1);
    } finally {
      h.setNow(FIXED_NOW);
    }
    expect((await SlotReservationModel.findOne({ orderId: order }).lean())?.state).toBe('EXPIRED');
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0 });
    await waitReply(order, 'slot.expired');

    await mh.publishConfirm(order);
    await until(() => replies(order, 'slot.reservation_failed').length >= 2);
    expect(await slotRow(slot)).toMatchObject({ held: 0, booked: 0 });
  });

  it('expiry does nothing when no hold is due', async () => {
    expect(await mh.expiryWorker.tick()).toBe(0);
  });
});

describe('outbox persists with the mutation (before the relay runs)', () => {
  // Last block: it permanently stops the shared relay's loop so the reply can be seen PENDING.
  it('the reply is queued as PENDING until the relay publishes it', async () => {
    await mh.relay.stop();
    const order = orderId('outbox1');
    await mh.publishReserve(order, O, slotIds[15]!, deadline());

    let row = null;
    for (let i = 0; i < 100 && !row; i++) {
      row = await outboxCollection().findOne({
        type: 'slot.reserved',
        'payload.payload.orderId': order,
      });
      if (!row) await sleep(100);
    }
    expect(row?.state).toBe('PENDING');
    expect(await slotRow(slotIds[15]!)).toMatchObject({ held: 1 });
    expect(reply(order, 'slot.reserved')).toBeUndefined();

    expect(await mh.relayTick()).toBeGreaterThanOrEqual(1);
    await waitReply(order, 'slot.reserved');
  });
});
