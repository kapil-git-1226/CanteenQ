import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SlotModel } from '../../services/slot-service/src/models/slot.model.js';
import {
  FIXED_DATE,
  FIXED_NOW,
  catalogOutlet,
  cleanupSlotDb,
  connectSlotDb,
  makeSlotHarness,
  outletId,
  run,
  type SlotHarness,
} from './helpers/slot.js';

let h: SlotHarness;
let admin: string;
let student: string;
let staff: string;

beforeAll(async () => {
  await connectSlotDb();
  h = await makeSlotHarness();
  admin = await h.bearer('admin');
  student = await h.bearer('student');
  staff = await h.bearer('staff');
});
afterAll(cleanupSlotDb);
beforeEach(() => h.setNow(FIXED_NOW));

const get = (path: string, auth = student) => request(h.app).get(path).set('Authorization', auth);
const orderId = (label: string) => `it${run}-${label}`;

describe('slot config and the outlet projection', () => {
  it('gets default scheduling from the first catalog snapshot and shows the projected hours', async () => {
    const id = outletId('cfg');
    await h.seedOutlet(id, { openTime: '07:30', closeTime: '21:00' });
    const res = await get(`/api/v1/outlets/${id}/slot-config`, admin);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      outletId: id,
      openTime: '07:30',
      closeTime: '21:00',
      timezone: 'Asia/Kolkata',
      outletActive: true,
      durationMins: 15,
      defaultCapacity: 10,
      cutoffMins: 10,
    });
  });

  it('an admin updates only the scheduling fields', async () => {
    const id = outletId('cfg2');
    await h.seedOutlet(id);
    const put = await request(h.app)
      .put(`/api/v1/outlets/${id}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 30, defaultCapacity: 20, cutoffMins: 5 });
    expect(put.status).toBe(200);
    expect(put.body.data).toMatchObject({ durationMins: 30, defaultCapacity: 20, cutoffMins: 5 });
    expect(put.body.data.openTime).toBe('08:00');
  });

  it('loads an outlet the service has not seen yet from the catalog when it is first configured', async () => {
    const id = outletId('cfg3');
    h.catalog.set(id, catalogOutlet(id)); // known to the catalog, never projected here
    expect((await get(`/api/v1/outlets/${id}/slot-config`, admin)).status).toBe(404);
    const put = await request(h.app)
      .put(`/api/v1/outlets/${id}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 20, defaultCapacity: 8, cutoffMins: 10 });
    expect(put.status).toBe(200);
    expect(put.body.data.outletId).toBe(id);
  });

  it('refuses to configure an outlet the catalog does not know', async () => {
    const res = await request(h.app)
      .put(`/api/v1/outlets/${outletId('ghost')}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 15, defaultCapacity: 10, cutoffMins: 10 });
    expect(res.status).toBe(404);
  });

  it('rejects out-of-range or unexpected scheduling input', async () => {
    const id = outletId('cfg4');
    await h.seedOutlet(id);
    const put = (body: object) =>
      request(h.app)
        .put(`/api/v1/outlets/${id}/slot-config`)
        .set('Authorization', admin)
        .send(body);
    const ok = { durationMins: 15, defaultCapacity: 10, cutoffMins: 10 };
    expect((await put({ ...ok, durationMins: 5 })).status).toBe(400);
    expect((await put({ ...ok, defaultCapacity: 0 })).status).toBe(400);
    expect((await put({ ...ok, cutoffMins: 500 })).status).toBe(400);
    expect((await put({ ...ok, openTime: '06:00' })).status).toBe(400);
    expect((await put({ durationMins: 15 })).status).toBe(400);
  });

  it('the projection only moves forward: an older snapshot is ignored', async () => {
    const id = outletId('proj');
    await h.seedOutlet(id, { configVersion: 2, closeTime: '12:00' });
    h.catalog.set(id, catalogOutlet(id, { configVersion: 1, closeTime: '10:00' }));
    expect(await h.services.projection.refresh(id)).toBe('stale');
    const res = await get(`/api/v1/outlets/${id}/slot-config`, admin);
    expect(res.body.data.closeTime).toBe('12:00');

    h.catalog.set(id, catalogOutlet(id, { configVersion: 3, closeTime: '14:00' }));
    expect(await h.services.projection.refresh(id)).toBe('updated');
    expect((await get(`/api/v1/outlets/${id}/slot-config`, admin)).body.data.closeTime).toBe(
      '14:00',
    );
  });

  it('keeps scheduling when the projection changes', async () => {
    const id = outletId('proj2');
    await h.seedOutlet(id);
    await request(h.app)
      .put(`/api/v1/outlets/${id}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 30, defaultCapacity: 25, cutoffMins: 15 });
    h.catalog.set(id, catalogOutlet(id, { configVersion: 2, closeTime: '11:00' }));
    await h.services.projection.refresh(id);
    expect((await get(`/api/v1/outlets/${id}/slot-config`, admin)).body.data).toMatchObject({
      closeTime: '11:00',
      durationMins: 30,
      defaultCapacity: 25,
      cutoffMins: 15,
    });
  });
});

describe('slot generation', () => {
  const generate = (id: string, body: object = {}, auth = admin) =>
    request(h.app)
      .post(`/api/v1/outlets/${id}/slots/generate`)
      .set('Authorization', auth)
      .send(body);

  it('creates today and tomorrow, and running it again creates nothing', async () => {
    const id = outletId('gen');
    await h.seedOutlet(id); // 08:00-10:00 at 15 minutes = 8 windows a day
    const first = await generate(id);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({
      dates: [FIXED_DATE, '2030-06-11'],
      created: 16,
      existing: 0,
    });
    const second = await generate(id);
    expect(second.body.data).toMatchObject({ created: 0, existing: 16 });
    expect(await SlotModel.countDocuments({ outletId: id })).toBe(16);
  });

  it('creates windows with correct UTC instants, default capacity and an empty counter state', async () => {
    const id = outletId('gen2');
    await h.seedOutlet(id);
    await generate(id, { days: 1 });
    const res = await get(`/api/v1/outlets/${id}/slots?date=${FIXED_DATE}`);
    expect(res.status).toBe(200);
    expect(res.body.meta).toMatchObject({ serviceDate: FIXED_DATE, total: 8 });
    const slots = res.body.data as { startTime: string; startsAt: string; endsAt: string }[];
    expect(slots.map((s) => s.startTime)).toEqual([
      '08:00',
      '08:15',
      '08:30',
      '08:45',
      '09:00',
      '09:15',
      '09:30',
      '09:45',
    ]);
    // 08:00 in Asia/Kolkata (UTC+05:30) is 02:30 UTC.
    expect(slots[0]).toMatchObject({
      startsAt: '2030-06-10T02:30:00.000Z',
      endsAt: '2030-06-10T02:45:00.000Z',
      capacity: 10,
      held: 0,
      booked: 0,
      remaining: 10,
      crowd: 'quiet',
      bookable: true,
      unavailableReason: null,
      status: 'open',
    });
  });

  it('skips windows that have already started', async () => {
    const id = outletId('gen3');
    await h.seedOutlet(id);
    h.setNow(new Date('2030-06-10T03:00:00.000Z')); // 08:30 IST: 08:00, 08:15 and 08:30 are past
    const res = await generate(id);
    expect(res.body.data.created).toBe(5 + 8);
    const today = await get(`/api/v1/outlets/${id}/slots?date=${FIXED_DATE}`);
    expect((today.body.data as { startTime: string }[])[0]!.startTime).toBe('08:45');
  });

  it('uses the outlet timezone for "today": 01:30 IST on the 11th is the 11th, not the 10th', async () => {
    const id = outletId('gen4');
    await h.seedOutlet(id);
    h.setNow(new Date('2030-06-10T20:00:00.000Z'));
    const res = await generate(id, { days: 1 });
    expect(res.body.data.dates).toEqual(['2030-06-11']);
  });

  it('generates in the outlet timezone with daylight saving (New York, UTC-4 in June)', async () => {
    const id = outletId('gen5');
    await h.seedOutlet(id, { timezone: 'America/New_York', openTime: '08:00', closeTime: '09:00' });
    await request(h.app)
      .put(`/api/v1/outlets/${id}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 30, defaultCapacity: 5, cutoffMins: 10 });
    h.setNow(new Date('2030-06-10T10:00:00.000Z')); // 06:00 EDT
    await generate(id, { days: 1 });
    const res = await get(`/api/v1/outlets/${id}/slots?date=2030-06-10`);
    expect((res.body.data as { startsAt: string }[]).map((s) => s.startsAt)).toEqual([
      '2030-06-10T12:00:00.000Z',
      '2030-06-10T12:30:00.000Z',
    ]);
  });

  it('applies new scheduling only to slots generated afterwards, never rewriting existing ones', async () => {
    const id = outletId('gen6');
    await h.seedOutlet(id);
    await generate(id, { days: 1 });
    await request(h.app)
      .put(`/api/v1/outlets/${id}/slot-config`)
      .set('Authorization', admin)
      .send({ durationMins: 30, defaultCapacity: 99, cutoffMins: 10 });
    const again = await generate(id, { days: 2 });
    // Today's eight 15-minute windows keep capacity 10 even though 30-minute windows now start at
    // some of the same times. Only tomorrow, which had nothing yet, gets the new settings.
    const today = await get(`/api/v1/outlets/${id}/slots?date=${FIXED_DATE}`);
    const startTimes = (today.body.data as { startTime: string; capacity: number }[]).filter(
      (s) => s.capacity === 10,
    );
    expect(startTimes).toHaveLength(8);
    expect(again.body.data.created).toBeGreaterThan(0);
  });

  it('refuses to generate for an inactive outlet', async () => {
    const id = outletId('gen7');
    await h.seedOutlet(id, { active: false });
    const res = await generate(id);
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('OUTLET_INACTIVE');
  });

  it('the worker generates for active outlets only', async () => {
    const live = outletId('wk1');
    const dead = outletId('wk2');
    await h.seedOutlet(live);
    await h.seedOutlet(dead, { active: false });
    await h.services.schedule.generateForAllActive(1);
    expect(await SlotModel.countDocuments({ outletId: live })).toBe(8);
    expect(await SlotModel.countDocuments({ outletId: dead })).toBe(0);
  });

  it('rejects an out-of-range day count and non-admin callers', async () => {
    const id = outletId('gen8');
    await h.seedOutlet(id);
    expect((await generate(id, { days: 30 })).status).toBe(400);
    expect((await generate(id, {}, student)).status).toBe(403);
    expect((await generate(id, {}, staff)).status).toBe(403);
  });
});

describe('listing slots', () => {
  it('404 for an outlet with no schedule, 400 for a bad date, empty list for a date with no slots', async () => {
    expect((await get(`/api/v1/outlets/${outletId('none')}/slots`)).status).toBe(404);
    const id = outletId('lst');
    await h.seedOutlet(id);
    expect((await get(`/api/v1/outlets/${id}/slots?date=2030-02-30`)).status).toBe(400);
    expect((await get(`/api/v1/outlets/${id}/slots?date=tomorrow`)).status).toBe(400);
    expect((await get(`/api/v1/outlets/${id}/slots?extra=1`)).status).toBe(400);
    const empty = await get(`/api/v1/outlets/${id}/slots?date=2031-01-01`);
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);
  });

  it('reports occupancy, crowd level and why a window cannot be booked', async () => {
    const id = outletId('lst2');
    await h.seedOutlet(id);
    await h.services.schedule.generate(id, 1);
    const slots = (await get(`/api/v1/outlets/${id}/slots`)).body.data as {
      id: string;
      startTime: string;
    }[];
    const [a, b, c] = [slots[0]!, slots[1]!, slots[2]!];

    // 5 of 10 held: busy. 8 of 10: crowded. 10 of 10: full.
    const fill = async (slotId: string, n: number, tag: string) => {
      for (let i = 0; i < n; i++) {
        const r = await h.services.reservations.reserveStandalone({
          orderId: orderId(`${tag}-${i}`),
          outletId: id,
          slotId,
          expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
        });
        expect(r.ok).toBe(true);
      }
    };
    await fill(a.id, 5, 'a');
    await fill(b.id, 8, 'b');
    await fill(c.id, 10, 'c');

    const res = (await get(`/api/v1/outlets/${id}/slots`)).body.data as {
      id: string;
      crowd: string;
      remaining: number;
      bookable: boolean;
      unavailableReason: string | null;
    }[];
    const by = (slotId: string) => res.find((s) => s.id === slotId)!;
    expect(by(a.id)).toMatchObject({ crowd: 'busy', remaining: 5, bookable: true });
    expect(by(b.id)).toMatchObject({ crowd: 'crowded', remaining: 2, bookable: true });
    expect(by(c.id)).toMatchObject({
      crowd: 'full',
      remaining: 0,
      bookable: false,
      unavailableReason: 'FULL',
    });
  });

  it('marks windows inside the cutoff as unavailable', async () => {
    const id = outletId('lst3');
    await h.seedOutlet(id);
    await h.services.schedule.generate(id, 1);
    // 08:00 IST starts at 02:30Z. With a 10 minute cutoff, now = 02:20Z is exactly on the line.
    h.setNow(new Date('2030-06-10T02:20:00.000Z'));
    const rows = (await get(`/api/v1/outlets/${id}/slots`)).body.data as {
      startTime: string;
      bookable: boolean;
      unavailableReason: string | null;
    }[];
    expect(rows[0]).toMatchObject({
      startTime: '08:00',
      bookable: false,
      unavailableReason: 'CUTOFF',
    });
    expect(rows[1]).toMatchObject({ startTime: '08:15', bookable: true });
  });

  it('marks every window unavailable when the outlet becomes inactive', async () => {
    const id = outletId('lst4');
    await h.seedOutlet(id);
    await h.services.schedule.generate(id, 1);
    h.catalog.set(id, catalogOutlet(id, { configVersion: 2, active: false }));
    await h.services.projection.refresh(id);
    const rows = (await get(`/api/v1/outlets/${id}/slots`)).body.data as {
      bookable: boolean;
      unavailableReason: string | null;
    }[];
    expect(rows.every((r) => !r.bookable && r.unavailableReason === 'OUTLET_INACTIVE')).toBe(true);
  });
});

describe('editing a slot', () => {
  async function oneSlot(label: string) {
    const id = outletId(label);
    await h.seedOutlet(id);
    await h.services.schedule.generate(id, 1);
    const first = (await get(`/api/v1/outlets/${id}/slots`)).body.data[0] as { id: string };
    return { id, slotId: first.id };
  }
  const patch = (slotId: string, body: object, auth = admin) =>
    request(h.app).patch(`/api/v1/slots/${slotId}`).set('Authorization', auth).send(body);

  it('raises and lowers capacity while nothing is committed, and bumps the version', async () => {
    const { slotId } = await oneSlot('pat1');
    const up = await patch(slotId, { capacity: 15 });
    expect(up.status).toBe(200);
    expect(up.body.data.slot).toMatchObject({ capacity: 15, version: 2 });
    expect((await patch(slotId, { capacity: 4 })).body.data.slot).toMatchObject({
      capacity: 4,
      version: 3,
    });
  });

  it('rejects a capacity below what is already held or booked, and allows exactly that number', async () => {
    const { id, slotId } = await oneSlot('pat2');
    for (let i = 0; i < 3; i++) {
      await h.services.reservations.reserveStandalone({
        orderId: orderId(`pat2-${i}`),
        outletId: id,
        slotId,
        expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
      });
    }
    const low = await patch(slotId, { capacity: 2 });
    expect(low.status).toBe(409);
    expect(low.body.error.details.reason).toBe('CAPACITY_BELOW_COMMITTED');
    expect((await patch(slotId, { capacity: 3 })).status).toBe(200);
    // And the counters were not disturbed by the rejected edit.
    const row = await SlotModel.findById(slotId).lean();
    expect(row).toMatchObject({ held: 3, booked: 0, capacity: 3 });
  });

  it('closing a slot blocks new reservations but keeps existing ones', async () => {
    const { id, slotId } = await oneSlot('pat3');
    const keep = await h.services.reservations.reserveStandalone({
      orderId: orderId('pat3-keep'),
      outletId: id,
      slotId,
      expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
    });
    expect(keep.ok).toBe(true);

    expect((await patch(slotId, { status: 'closed' })).body.data.slot.status).toBe('closed');
    const blocked = await h.services.reservations.reserveStandalone({
      orderId: orderId('pat3-new'),
      outletId: id,
      slotId,
      expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
    });
    expect(blocked).toMatchObject({ ok: false, reasonCode: 'SLOT_CLOSED' });
    expect(await SlotModel.findById(slotId).lean()).toMatchObject({ held: 1, status: 'closed' });

    await patch(slotId, { status: 'open' });
    const again = await h.services.reservations.reserveStandalone({
      orderId: orderId('pat3-new'),
      outletId: id,
      slotId,
      expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
    });
    expect(again.ok).toBe(true);
  });

  it('404 for an unknown slot, 400 for a bad id or empty or unknown body, 403 for non-admins', async () => {
    const { slotId } = await oneSlot('pat4');
    expect((await patch('b'.repeat(24), { capacity: 5 })).status).toBe(404);
    expect((await patch('not-an-id', { capacity: 5 })).status).toBe(400);
    expect((await patch(slotId, {})).status).toBe(400);
    expect((await patch(slotId, { held: 0 })).status).toBe(400);
    expect((await patch(slotId, { capacity: 0 })).status).toBe(400);
    expect((await patch(slotId, { capacity: 5 }, student)).status).toBe(403);
    expect((await patch(slotId, { capacity: 5 }, staff)).status).toBe(403);
  });
});

describe('internal routes', () => {
  it('lets a known service read a slot and a reservation, and 404s for unknown ones', async () => {
    const id = outletId('int');
    await h.seedOutlet(id);
    await h.services.schedule.generate(id, 1);
    const slot = (await get(`/api/v1/outlets/${id}/slots`)).body.data[0] as { id: string };
    const order = orderId('int-1');
    await h.services.reservations.reserveStandalone({
      orderId: order,
      outletId: id,
      slotId: slot.id,
      expiresAt: new Date(FIXED_NOW.getTime() + 600_000),
    });
    const token = await h.serviceToken('order-service');

    const s = await request(h.app).get(`/internal/slots/${slot.id}`).set('x-service-token', token);
    expect(s.status).toBe(200);
    expect(s.body.data).toMatchObject({ id: slot.id, held: 1, capacity: 10 });

    const r = await request(h.app)
      .get(`/internal/reservations/${order}`)
      .set('x-service-token', token);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ orderId: order, slotId: slot.id, state: 'HELD' });

    expect(
      (
        await request(h.app)
          .get(`/internal/slots/${'c'.repeat(24)}`)
          .set('x-service-token', token)
      ).status,
    ).toBe(404);
    expect(
      (await request(h.app).get('/internal/reservations/nope').set('x-service-token', token))
        .status,
    ).toBe(404);
  });

  it('rejects a tampered service token', async () => {
    const token = await h.serviceToken('order-service');
    expect(
      (
        await request(h.app)
          .get(`/internal/slots/${'c'.repeat(24)}`)
          .set('x-service-token', `${token}x`)
      ).status,
    ).toBe(403);
  });
});
