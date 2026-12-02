import { runInTransaction } from '@canteenq/http-common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SlotReservationModel } from '../../services/slot-service/src/models/slot-reservation.model.js';
import { SlotModel } from '../../services/slot-service/src/models/slot.model.js';
import type { ReserveOutcome } from '../../services/slot-service/src/services/reservation.service.js';
import {
  FIXED_NOW,
  cleanupSlotDb,
  connectSlotDb,
  makeSlotHarness,
  outletId,
  run,
  sleep,
  type SlotHarness,
} from '../integration/helpers/slot.js';

/**
 * Parallel transactions against one real replica set (planning.md Phase 3). The clock is fixed so
 * deadlines and the cutoff never interfere, except in the expiry race where it must be real.
 */
const orderId = (label: string, i = 0) => `it${run}-${label}-${i}`;
const later = (ms = 10 * 60_000) => new Date(FIXED_NOW.getTime() + ms);

let h: SlotHarness;
beforeAll(async () => {
  await connectSlotDb();
  h = await makeSlotHarness();
});
afterAll(cleanupSlotDb);

/** A single bookable slot far from "now" and from any cutoff, with the given capacity. */
async function makeSlot(label: string, capacity: number, startsAt: Date = later(3 * 3_600_000)) {
  const id = outletId(label);
  await h.seedOutlet(id);
  const slot = await SlotModel.create({
    outletId: id,
    serviceDate: '2030-06-10',
    startTime: '12:00',
    endTime: '12:15',
    startsAt,
    endsAt: new Date(startsAt.getTime() + 15 * 60_000),
    capacity,
    held: 0,
    booked: 0,
    cancelledAfterCutoff: 0,
    status: 'open',
    version: 1,
  });
  return { outlet: id, slotId: slot._id.toString() };
}

/** The slot's counters must match its reservations exactly, and never exceed capacity. */
async function expectConsistent(slotId: string) {
  const slot = (await SlotModel.findById(slotId).lean())!;
  const [held, booked] = await Promise.all([
    SlotReservationModel.countDocuments({ slotId, state: 'HELD' }),
    SlotReservationModel.countDocuments({ slotId, state: 'CONFIRMED' }),
  ]);
  expect(slot.held).toBe(held);
  expect(slot.booked).toBe(booked);
  expect(slot.held).toBeGreaterThanOrEqual(0);
  expect(slot.booked).toBeGreaterThanOrEqual(0);
  expect(slot.held + slot.booked).toBeLessThanOrEqual(slot.capacity);
  return slot;
}

describe('slot reservation under contention', () => {
  it('50 parallel attempts for 10 places: exactly 10 holds and 40 business conflicts', async () => {
    const { outlet, slotId } = await makeSlot('c50', 10);
    const outcomes = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        h.services.reservations.reserveStandalone({
          orderId: orderId('c50', i),
          outletId: outlet,
          slotId,
          expiresAt: later(),
        }),
      ),
    );

    const ok = outcomes.filter((o) => o.ok);
    const refused = outcomes.filter((o): o is Extract<ReserveOutcome, { ok: false }> => !o.ok);
    expect(ok).toHaveLength(10);
    expect(refused).toHaveLength(40);
    expect(new Set(refused.map((r) => r.reasonCode))).toEqual(new Set(['SLOT_FULL']));

    const slot = await expectConsistent(slotId);
    expect(slot).toMatchObject({ held: 10, booked: 0, capacity: 10 });
    expect(await SlotReservationModel.countDocuments({ slotId })).toBe(10);
  });

  it('the same order requested 20 times at once is held exactly once', async () => {
    const { outlet, slotId } = await makeSlot('cdup', 10);
    const order = orderId('cdup');
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, () =>
        h.services.reservations.reserveStandalone({
          orderId: order,
          outletId: outlet,
          slotId,
          expiresAt: later(),
        }),
      ),
    );
    expect(outcomes.every((o) => o.ok)).toBe(true);
    expect(outcomes.filter((o) => o.ok && !o.replay)).toHaveLength(1);
    expect(await SlotReservationModel.countDocuments({ orderId: order })).toBe(1);
    expect(await expectConsistent(slotId)).toMatchObject({ held: 1, booked: 0 });
  });

  it('a mix of parallel reserves, confirms and releases keeps every counter consistent', async () => {
    const { outlet, slotId } = await makeSlot('cmix', 12);
    const orders = Array.from({ length: 30 }, (_, i) => orderId('cmix', i));
    const reserved = await Promise.all(
      orders.map((o) =>
        h.services.reservations.reserveStandalone({
          orderId: o,
          outletId: outlet,
          slotId,
          expiresAt: later(),
        }),
      ),
    );
    const held = orders.filter((_, i) => reserved[i]!.ok);
    expect(held).toHaveLength(12);

    // Confirm a third, release a third, leave a third held, all at the same time.
    await Promise.all(
      held.map((o, i) =>
        i % 3 === 0
          ? runInTransaction((s) => h.services.reservations.confirm(o, s))
          : i % 3 === 1
            ? runInTransaction((s) => h.services.reservations.release(o, s))
            : Promise.resolve(),
      ),
    );
    const slot = await expectConsistent(slotId);
    expect(slot).toMatchObject({ held: 4, booked: 4 });

    // The 4 released places are reusable by 4 of the earlier refused orders.
    const refused = orders.filter((_, i) => !reserved[i]!.ok);
    const retry = await Promise.all(
      refused.map((o) =>
        h.services.reservations.reserveStandalone({
          orderId: `${o}-retry`,
          outletId: outlet,
          slotId,
          expiresAt: later(),
        }),
      ),
    );
    expect(retry.filter((r) => r.ok)).toHaveLength(4);
    await expectConsistent(slotId);
  });

  it('a capacity edit racing with reservations can never push capacity below what is committed', async () => {
    const { outlet, slotId } = await makeSlot('ccap', 30);
    const reserves = Array.from({ length: 30 }, (_, i) =>
      h.services.reservations.reserveStandalone({
        orderId: orderId('ccap', i),
        outletId: outlet,
        slotId,
        expiresAt: later(),
      }),
    );
    // Keep trying to shrink the slot to 5 while places are being taken.
    const shrinks = Array.from({ length: 15 }, () =>
      h.services.schedule.patchSlot(slotId, { capacity: 5 }).then(
        () => 'applied' as const,
        () => 'rejected' as const,
      ),
    );
    await Promise.all([...reserves, ...shrinks]);
    const slot = await expectConsistent(slotId);
    expect(slot.held + slot.booked).toBeLessThanOrEqual(slot.capacity);
  });
});

describe('expiry racing with confirmation', () => {
  it('each reservation ends confirmed or expired, never both, and the counters agree', async () => {
    // Real time: the race is between a confirm and the worker around the same deadline.
    const real = await makeSlotHarness({ fixedNow: null });
    const id = outletId('crace');
    await real.seedOutlet(id);
    const startsAt = new Date(Date.now() + 3 * 86_400_000);
    const slot = await SlotModel.create({
      outletId: id,
      serviceDate: '2030-06-13',
      startTime: '12:00',
      endTime: '12:15',
      startsAt,
      endsAt: new Date(startsAt.getTime() + 900_000),
      capacity: 40,
      held: 0,
      booked: 0,
      cancelledAfterCutoff: 0,
      status: 'open',
      version: 1,
    });
    const slotId = slot._id.toString();

    const N = 30;
    const orders = Array.from({ length: N }, (_, i) => orderId('crace', i));
    // Thirty parallel reserves contend on one slot and take a few seconds, so the deadline must
    // be far enough out that every reserve finishes before it; then the test waits for it.
    const deadline = new Date(Date.now() + 12_000);
    const reserved = await Promise.all(
      orders.map((o) =>
        real.services.reservations.reserveStandalone({
          orderId: o,
          outletId: id,
          slotId,
          expiresAt: deadline,
        }),
      ),
    );
    expect(reserved.every((r) => r.ok)).toBe(true);

    // Fire confirmations and expiry sweeps across the deadline.
    const wait = deadline.getTime() - Date.now() - 200;
    if (wait > 0) await sleep(wait);
    const confirms = orders.map(async (o, i) => {
      await sleep(i * 15);
      return runInTransaction((s) => real.services.reservations.confirm(o, s));
    });
    const sweeps = (async () => {
      for (let i = 0; i < 12; i++) {
        await runInTransaction((s) => real.services.reservations.expireOne(s)).catch(() => false);
        await sleep(40);
      }
    })();
    await Promise.all([...confirms, sweeps]);
    // Sweep until nothing is left due.
    while (await runInTransaction((s) => real.services.reservations.expireOne(s))) {
      /* drain */
    }

    const states = await SlotReservationModel.find({ slotId }).lean();
    expect(states).toHaveLength(N);
    expect(states.every((r) => r.state === 'CONFIRMED' || r.state === 'EXPIRED')).toBe(true);
    const confirmed = states.filter((r) => r.state === 'CONFIRMED').length;
    const final = await SlotModel.findById(slotId).lean();
    expect(final).toMatchObject({ held: 0, booked: confirmed });
    expect((final?.held ?? 0) + (final?.booked ?? 0)).toBeLessThanOrEqual(final!.capacity);
    await SlotReservationModel.deleteMany({ slotId });
    await SlotModel.deleteOne({ _id: slotId });
  });
});
