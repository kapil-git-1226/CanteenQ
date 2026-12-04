import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  OrderFactModel,
  PaymentFactModel,
} from '../../services/analytics-service/src/models/facts.model.js';
import {
  NOW,
  at,
  cleanupAnalyticsDb,
  connectAnalyticsDb,
  makeAnalyticsHarness,
  newId,
  orderMessage,
  outletOf,
  paymentMessage,
  slotMessage,
  type AnalyticsHarness,
} from './helpers/analytics.js';

let h: AnalyticsHarness;
let admin: string;
const O = outletOf('a');
const OTHER = outletOf('b');
const D1 = '2030-06-10'; // a Monday
const D2 = '2030-06-11'; // a Tuesday
const range = `from=${D1}&to=${D2}`;

const Samosa = (qty: number) => ({ menuItemId: 'm1', name: 'Samosa', pricePaise: 2000, qty });
const Chai = (qty: number, pricePaise = 1000) => ({
  menuItemId: 'm2',
  name: 'Chai',
  pricePaise,
  qty,
});
const Dosa = { menuItemId: 'm3', name: 'Dosa', pricePaise: 5000, qty: 1 };
const Thali = { menuItemId: 'm4', name: 'Thali', pricePaise: 6000, qty: 1 };

const collected = (sp: { created: string; ready: string; picked: string }) =>
  [
    ['PLACED', sp.created],
    ['ACCEPTED', sp.created],
    ['PREPARING', sp.created],
    ['READY', sp.ready],
    ['PICKED_UP', sp.picked],
  ] as Array<[string, string]>;

/**
 * One outlet, two days, with known answers:
 *  A counter, collected, arrival recorded     B counter, collected, no arrival recorded
 *  C online, collected                         D online, paid then cancelled and refunded
 *  E counter, prepared and never collected     F failed checkout
 *  G counter, placed (after midnight local)    H counter, collected on day two
 */
beforeAll(async () => {
  await connectAnalyticsDb();
  h = await makeAnalyticsHarness();
  admin = await h.bearer('admin');
  const send = (m: Parameters<AnalyticsHarness['projector']['applyMessage']>[0]) =>
    h.projector.applyMessage(m);

  const A = newId();
  await send(
    orderMessage({
      id: A,
      outletId: O,
      date: D1,
      slotStart: at(D1, '06:30:00'),
      status: 'PICKED_UP',
      version: 6,
      total: 4000,
      paymentStatus: 'PAID_AT_COUNTER',
      items: [Samosa(2)],
      created: at(D1, '05:50:00'),
      steps: collected({
        created: at(D1, '05:50:05'),
        ready: at(D1, '06:10:00'),
        picked: at(D1, '06:31:00'),
      }),
      checkInAt: at(D1, '06:26:00'),
    }),
  );
  const B = newId();
  await send(
    orderMessage({
      id: B,
      outletId: O,
      date: D1,
      slotStart: at(D1, '06:30:00'),
      status: 'PICKED_UP',
      version: 6,
      total: 3000,
      paymentStatus: 'PAID_AT_COUNTER',
      items: [Samosa(1), Chai(1)],
      created: at(D1, '05:40:00'),
      steps: collected({
        created: at(D1, '05:40:05'),
        ready: at(D1, '06:12:00'),
        picked: at(D1, '06:40:00'),
      }),
    }),
  );
  const C = newId();
  await send(paymentMessage('payment.captured', C, 5000, O));
  await send(
    orderMessage({
      id: C,
      outletId: O,
      date: D1,
      slotStart: at(D1, '07:00:00'),
      status: 'PICKED_UP',
      version: 6,
      method: 'ONLINE',
      paymentStatus: 'CAPTURED',
      total: 5000,
      items: [Dosa],
      created: at(D1, '06:20:00'),
      steps: collected({
        created: at(D1, '06:20:05'),
        ready: at(D1, '06:50:00'),
        picked: at(D1, '07:05:00'),
      }),
    }),
  );
  const Dd = newId();
  await send(paymentMessage('payment.captured', Dd, 2500, O));
  await send(
    orderMessage({
      id: Dd,
      outletId: O,
      date: D1,
      slotStart: at(D1, '07:00:00'),
      status: 'CANCELLED',
      version: 3,
      method: 'ONLINE',
      paymentStatus: 'REFUNDED',
      total: 2500,
      items: [Chai(1, 2500)],
      created: at(D1, '06:30:00'),
      steps: [
        ['PLACED', at(D1, '06:30:05')],
        ['CANCELLED', at(D1, '06:35:00')],
      ],
    }),
  );
  await send(paymentMessage('payment.refunded', Dd, 2500));
  await send(
    orderMessage({
      outletId: O,
      date: D1,
      slotStart: at(D1, '06:30:00'),
      status: 'NO_SHOW',
      version: 6,
      total: 1500,
      items: [Chai(1, 1500)],
      created: at(D1, '05:45:00'),
      steps: [
        ['PLACED', at(D1, '05:45:05')],
        ['ACCEPTED', at(D1, '05:46:00')],
        ['PREPARING', at(D1, '05:47:00')],
        ['READY', at(D1, '05:55:00')],
        ['NO_SHOW', at(D1, '07:00:00')],
      ],
    }),
  );
  await send(
    orderMessage({
      outletId: O,
      date: D1,
      slotStart: at(D1, '06:30:00'),
      status: 'FAILED',
      version: 3,
      total: 2000,
      created: at(D1, '05:30:00'),
      steps: [
        ['COMPENSATING', at(D1, '05:30:10')],
        ['FAILED', at(D1, '05:30:20')],
      ],
    }),
  );
  // 20:00Z on the 10th is 01:30 on the 11th in Asia/Kolkata: Tuesday, not Monday.
  await send(
    orderMessage({
      outletId: O,
      date: D2,
      slotStart: at(D1, '20:00:00'),
      status: 'PLACED',
      version: 2,
      total: 2000,
      items: [Samosa(1)],
      created: at(D1, '19:00:00'),
      steps: [['PLACED', at(D1, '19:00:05')]],
    }),
  );
  await send(
    orderMessage({
      outletId: O,
      date: D2,
      slotStart: at(D2, '08:00:00'),
      status: 'PICKED_UP',
      version: 6,
      total: 6000,
      paymentStatus: 'PAID_AT_COUNTER',
      items: [Thali],
      created: at(D2, '07:00:00'),
      steps: collected({
        created: at(D2, '07:00:05'),
        ready: at(D2, '07:30:00'),
        picked: at(D2, '08:02:00'),
      }),
    }),
  );
  // Another outlet must never leak into O's numbers.
  await send(
    orderMessage({
      outletId: OTHER,
      date: D1,
      slotStart: at(D1, '06:30:00'),
      status: 'PICKED_UP',
      version: 6,
      total: 9999,
      paymentStatus: 'PAID_AT_COUNTER',
      steps: collected({
        created: at(D1, '05:00:05'),
        ready: at(D1, '05:10:00'),
        picked: at(D1, '06:31:00'),
      }),
    }),
  );
  await send(slotMessage({ outletId: O, date: D1, booked: 4, version: 5 }));
  await send(slotMessage({ outletId: O, date: D2, booked: 1, version: 2 }));
});
afterAll(cleanupAnalyticsDb);

const get = async (path: string, auth = admin) =>
  request(h.app).get(`/api/v1/admin/analytics/${path}`).set('Authorization', auth);

describe('overview', () => {
  it('counts orders and outcomes from the facts, and keeps outlets apart', async () => {
    const res = await get(`overview?outletId=${O}&${range}`);
    expect(res.status).toBe(200);
    const d = res.body.data;
    // A, B, C, E, G, H reached PLACED and were not cancelled.
    expect(d.totals).toEqual({
      orders: 6,
      active: 1,
      pickedUp: 4,
      noShow: 1,
      cancelled: 1,
      failed: 1,
    });
    expect(d.noShowRate).toBe(0.2);
    expect(d.meta).toMatchObject({ outletId: O, from: D1, to: D2, timezone: 'Asia/Kolkata' });
  });

  it('reports revenue as money received minus money returned, not gross order value', async () => {
    const d = (await get(`overview?outletId=${O}&${range}`)).body.data;
    expect(d.revenue).toMatchObject({
      onlineCapturedPaise: 7500,
      onlineRefundedPaise: 2500,
      counterRecordedPaise: 13000, // A 4000 + B 3000 + H 6000; not E (never collected) or G
      netPaise: 18000,
    });
    // The gross value of every order would be far higher; it is not what is reported.
    expect(d.revenue.netPaise).toBeLessThan(4000 + 3000 + 5000 + 2500 + 1500 + 2000 + 6000);
  });

  it('gives every day of the range, with a per-day order count and revenue', async () => {
    const d = (await get(`overview?outletId=${O}&${range}`)).body.data;
    expect(d.daily).toEqual([
      { date: D1, orders: 4, revenuePaise: 4000 + 3000 + 5000 },
      { date: D2, orders: 2, revenuePaise: 6000 },
    ]);
    const wide = (await get(`overview?outletId=${O}&from=2030-06-09&to=2030-06-12`)).body.data;
    expect(wide.daily.map((x: { date: string }) => x.date)).toEqual([
      '2030-06-09',
      D1,
      D2,
      '2030-06-12',
    ]);
    expect(wide.daily[0]).toEqual({ date: '2030-06-09', orders: 0, revenuePaise: 0 });
  });

  it('shows slot utilization as booked places over capacity', async () => {
    const d = (await get(`overview?outletId=${O}&${range}`)).body.data;
    expect(d.utilization).toMatchObject({ bookedSlots: 5, capacity: 20, ratio: 0.25, slots: 2 });
  });

  it('refund-before-capture and repeated refunds still net correctly', async () => {
    const id = newId();
    const out = outletOf('rf');
    await h.projector.applyMessage(paymentMessage('payment.refunded', id, 800));
    await h.projector.applyMessage(paymentMessage('payment.captured', id, 800, out));
    await h.projector.applyMessage(paymentMessage('payment.refunded', id, 500)); // smaller, later
    const fact = await PaymentFactModel.findOne({ orderId: id }).lean();
    expect(fact).toMatchObject({ capturedPaise: 800, refundedPaise: 800 });
  });
});

describe('timing', () => {
  it('measures a physical wait only from recorded check-ins, and says how many samples', async () => {
    const d = (await get(`wait-times?outletId=${O}&${range}`)).body.data;
    expect(d.collected).toBe(4); // A, B, C, H were collected
    expect(d.wait.samples).toBe(1); // only A recorded an arrival
    expect(d.wait.avgMinutes).toBe(5); // 06:26 -> 06:31
    expect(d.wait.coverage).toBe(0.25);
    expect(d.lead.samples).toBe(4);
    expect(d.prep.samples).toBe(4);
  });

  it('reports no wait at all, not zero, for a day without any recorded check-in', async () => {
    const d = (await get(`wait-times?outletId=${O}&${range}`)).body.data;
    const day2 = d.daily.find((x: { date: string }) => x.date === D2);
    expect(day2.wait).toEqual({ avgMinutes: null, samples: 0 });
    const day1 = d.daily.find((x: { date: string }) => x.date === D1);
    expect(day1.wait).toEqual({ avgMinutes: 5, samples: 1 });
  });

  it('computes lead time as collection minus creation, and preparation as ready minus preparing', async () => {
    const one = (await get(`wait-times?outletId=${O}&from=${D2}&to=${D2}`)).body.data;
    // H: created 07:00:00, collected 08:02:00; preparing 07:00:05, ready 07:30:00.
    expect(one.lead).toEqual({ avgMinutes: 62, samples: 1 });
    expect(one.prep.avgMinutes).toBe(29.9); // 07:00:05 to 07:30:00
  });
});

describe('no-shows', () => {
  it('uses collected plus missed as the base, and counts the prepared food as a waste proxy', async () => {
    const d = (await get(`no-shows?outletId=${O}&${range}`)).body.data;
    expect(d.totals).toMatchObject({
      noShow: 1,
      pickedUp: 4,
      rate: 0.2,
      wasteUnits: 1,
      wasteValuePaise: 1500,
    });
    expect(d.wasteNote).toMatch(/proxy/i);
  });

  it('has no rate when nothing was collected or missed', async () => {
    const d = (await get(`no-shows?outletId=${O}&from=2030-01-01&to=2030-01-05`)).body.data;
    expect(d.totals).toMatchObject({ noShow: 0, pickedUp: 0, rate: null });
  });
});

describe('peak hours and top items', () => {
  it('groups by local weekday and hour of the pickup window, not UTC', async () => {
    const d = (await get(`peak-hours?outletId=${O}&${range}`)).body.data;
    const cell = (weekday: number, hour: number) =>
      d.cells.find(
        (c: { weekday: number; hour: number }) => c.weekday === weekday && c.hour === hour,
      );
    // A, B, E at 12:00 and C at 12:30 local, all Monday.
    expect(cell(1, 12)).toMatchObject({ orders: 4, avgPerDay: 4 });
    // G's window starts 20:00Z Monday = 01:30 Tuesday local.
    expect(cell(2, 1)).toMatchObject({ orders: 1 });
    expect(cell(1, 20)).toBeUndefined();
    // H at 08:00Z = 13:30 Tuesday local.
    expect(cell(2, 13)).toMatchObject({ orders: 1 });
    expect(d.busiest[0]).toMatchObject({ weekday: 1, hour: 12, orders: 4 });
  });

  it('averages over the days that exist, not only the days with orders', async () => {
    // Four Mondays and no orders on three of them: 4 orders over 4 Mondays is 1 per Monday.
    const d = (await get(`peak-hours?outletId=${O}&from=2030-06-10&to=2030-07-07`)).body.data;
    const cell = d.cells.find(
      (c: { weekday: number; hour: number }) => c.weekday === 1 && c.hour === 12,
    );
    expect(d.weekdayDays['1']).toBe(4);
    expect(cell).toMatchObject({ orders: 4, avgPerDay: 1 });
  });

  it('ranks items by units, with their revenue, excluding cancelled and failed orders', async () => {
    const d = (await get(`top-items?outletId=${O}&${range}&limit=3`)).body.data;
    expect(d.items.map((i: { menuItemId: string }) => i.menuItemId)).toEqual(['m1', 'm2', 'm3']);
    expect(d.items[0]).toMatchObject({ units: 4, revenuePaise: 8000 });
    // D (cancelled) also bought m2; it must not count. B and E bought one each.
    expect(d.items[1]).toMatchObject({ units: 2 });
  });
});

describe('events arriving more than once or out of order', () => {
  const spec = (
    id: string,
    version: number,
    status: string,
    steps: Array<[string, string]> = [],
  ) => ({
    id,
    outletId: outletOf('ord'),
    date: D1,
    slotStart: at(D1, '06:30:00'),
    status,
    version,
    steps,
  });

  it('a repeated event changes nothing', async () => {
    const id = newId();
    const m = orderMessage(spec(id, 2, 'PLACED', [['PLACED', at(D1, '05:00:05')]]));
    expect(await h.projector.applyMessage(m)).toBe('applied');
    expect(await h.projector.applyMessage(m)).toBe('stale');
    expect(await OrderFactModel.countDocuments({ orderId: id })).toBe(1);
  });

  it('an older event never overwrites a newer one', async () => {
    const id = newId();
    await h.projector.applyMessage(
      orderMessage(
        spec(id, 6, 'PICKED_UP', [
          ['PLACED', at(D1, '05:00:05')],
          ['PICKED_UP', at(D1, '06:31:00')],
        ]),
      ),
    );
    const late = orderMessage(
      spec(id, 3, 'ACCEPTED', [
        ['PLACED', at(D1, '05:00:05')],
        ['ACCEPTED', at(D1, '05:02:00')],
      ]),
    );
    expect(await h.projector.applyMessage(late)).toBe('stale');
    const fact = await OrderFactModel.findOne({ orderId: id }).lean();
    expect(fact).toMatchObject({ status: 'PICKED_UP', version: 6 });
    expect(fact?.pickedUpAt).not.toBeNull();
  });

  it('events that arrive in reverse order end at the same state as in order', async () => {
    const a = newId();
    const b = newId();
    const steps = (to: string): Array<[string, string]> => [
      ['PLACED', at(D1, '05:00:05')],
      ['ACCEPTED', at(D1, '05:02:00')],
      ...(to === 'ACCEPTED'
        ? []
        : ([['PREPARING', at(D1, '05:04:00')]] as Array<[string, string]>)),
    ];
    for (const [id, order] of [
      [a, [2, 3, 4]],
      [b, [4, 3, 2]],
    ] as const) {
      for (const version of order) {
        const status = version === 2 ? 'PLACED' : version === 3 ? 'ACCEPTED' : 'PREPARING';
        await h.projector.applyMessage(orderMessage(spec(id, version, status, steps(status))));
      }
    }
    const [fa, fb] = await Promise.all([
      OrderFactModel.findOne({ orderId: a }).lean(),
      OrderFactModel.findOne({ orderId: b }).lean(),
    ]);
    expect(fa).toMatchObject({ status: 'PREPARING', version: 4 });
    expect(fb).toMatchObject({ status: 'PREPARING', version: 4 });
    expect(fb?.preparingAt?.toISOString()).toBe(fa?.preparingAt?.toISOString());
  });

  it('applies concurrent deliveries of one order exactly once', async () => {
    const id = newId();
    const m = orderMessage(spec(id, 2, 'PLACED', [['PLACED', at(D1, '05:00:05')]]));
    const results = await Promise.all(Array.from({ length: 8 }, () => h.projector.applyMessage(m)));
    expect(results.filter((r) => r === 'applied')).toHaveLength(1);
    expect(await OrderFactModel.countDocuments({ orderId: id })).toBe(1);
  });

  it('stores an item named like an operator as plain text', async () => {
    const id = newId();
    await h.projector.applyMessage(
      orderMessage({
        ...spec(id, 2, 'PLACED', [['PLACED', at(D1, '05:00:05')]]),
        items: [{ menuItemId: 'm9', name: '$evil', pricePaise: 100, qty: 1 }],
      }),
    );
    const fact = await OrderFactModel.findOne({ orderId: id }).lean();
    expect(fact?.items[0]?.name).toBe('$evil');
  });
});

describe('real versus demo data', () => {
  const DEMO = outletOf('demo');
  it('labels the synthetic history, and lets the admin ask for real data only', async () => {
    await h.projector.applyMessage(
      orderMessage({
        outletId: DEMO,
        date: D1,
        slotStart: at(D1, '06:30:00'),
        status: 'PICKED_UP',
        version: 6,
        total: 1234,
        paymentStatus: 'PAID_AT_COUNTER',
        steps: collected({
          created: at(D1, '05:00:05'),
          ready: at(D1, '05:10:00'),
          picked: at(D1, '06:31:00'),
        }),
      }),
      { synthetic: true },
    );
    const all = (await get(`overview?outletId=${DEMO}&${range}`)).body.data;
    expect(all.meta).toMatchObject({ data: 'all', containsDemoData: true });
    expect(all.revenue.counterRecordedPaise).toBe(1234);
    const real = (await get(`overview?outletId=${DEMO}&${range}&data=real`)).body.data;
    expect(real.meta.containsDemoData).toBe(false);
    expect(real.totals.orders).toBe(0);
    expect(real.revenue.netPaise).toBe(0);
    const demo = (await get(`overview?outletId=${DEMO}&${range}&data=demo`)).body.data;
    expect(demo.totals.orders).toBe(1);
  });

  it('real outlets are reported as real', async () => {
    const d = (await get(`overview?outletId=${O}&${range}`)).body.data;
    expect(d.meta.containsDemoData).toBe(false);
  });
});

describe('freshness', () => {
  it('reports when the projection last changed and how late that event was', async () => {
    const res = await get('status');
    expect(res.status).toBe(200);
    expect(res.body.data.lastUpdatedAt).toBeTruthy();
    expect(res.body.data.lastEventAt).toBe(NOW.toISOString());
    expect(res.body.data.eventsApplied).toBeGreaterThan(0);
    expect(res.body.data.lastProcessingDelayMs).toBeGreaterThanOrEqual(0);
  });

  it('demo seeding does not move the freshness record', async () => {
    const before = (await get('status')).body.data;
    await h.projector.applyMessage(
      orderMessage({
        outletId: outletOf('demo2'),
        date: D1,
        slotStart: at(D1, '06:30:00'),
        status: 'PLACED',
        steps: [['PLACED', at(D1, '05:00:05')]],
      }),
      { synthetic: true },
    );
    const after = (await get('status')).body.data;
    expect(after.eventsApplied).toBe(before.eventsApplied);
  });
});

describe('access and input', () => {
  it('is for admins only', async () => {
    expect((await get(`overview?${range}`, await h.bearer('student'))).status).toBe(403);
    expect((await get(`overview?${range}`, await h.bearer('staff'))).status).toBe(403);
    expect((await request(h.app).get('/api/v1/admin/analytics/overview')).status).toBe(401);
  });

  it('refuses a range over the maximum, an inverted range, and unknown or injected filters', async () => {
    for (const q of [
      'from=2030-01-01&to=2030-12-31',
      'from=2030-06-10&to=2030-06-01',
      'from=nope',
      'outletId[$ne]=x',
      'data=everything',
      'limit=999',
      'sneaky=1',
    ]) {
      const res = await get(`overview?${q}`);
      expect(res.status, q).toBe(400);
    }
  });

  it('defaults to the last 30 days ending today in the canteen time zone', async () => {
    const d = (await get(`overview?outletId=${O}`)).body.data;
    expect(d.meta.to).toBe('2030-06-12'); // NOW is 11:30 on the 12th in Asia/Kolkata
    expect(d.meta.from).toBe('2030-05-14');
    expect(d.daily).toHaveLength(30);
  });
});
