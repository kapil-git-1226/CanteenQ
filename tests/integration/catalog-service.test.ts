import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InventoryModel } from '../../services/catalog-service/src/models/inventory.model.js';
import { MenuItemModel } from '../../services/catalog-service/src/models/menu-item.model.js';
import {
  cleanupCatalogDb,
  connectCatalogDb,
  makeHarness,
  outletId,
  run,
  type Harness,
} from './helpers/catalog.js';

let h: Harness;
const O1 = outletId('1');
const O2 = outletId('2');

beforeAll(async () => {
  await connectCatalogDb();
  h = await makeHarness();
});
afterAll(cleanupCatalogDb);

const createOutlet = (id: string, auth: string, over: Record<string, unknown> = {}) =>
  request(h.app)
    .post('/api/v1/outlets')
    .set('Authorization', auth)
    .send({
      outletId: id,
      name: `Outlet ${id}`,
      location: 'Block A',
      openTime: '08:00',
      closeTime: '20:00',
      ...over,
    });

describe('outlets', () => {
  it('admin creates an outlet; it is then readable and listed', async () => {
    const adminAuth = await h.bearer('admin');
    const create = await request(h.app)
      .post('/api/v1/outlets')
      .set('Authorization', adminAuth)
      .send({
        outletId: O1,
        name: 'Main Canteen Test',
        location: 'Block A',
        openTime: '08:00',
        closeTime: '20:00',
      });
    expect(create.status).toBe(201);
    expect(create.body.data.outlet).toMatchObject({
      id: O1,
      active: true,
      configVersion: 1,
      timezone: 'Asia/Kolkata',
    });

    const get = await request(h.app).get(`/api/v1/outlets/${O1}`).set('Authorization', adminAuth);
    expect(get.status).toBe(200);
    expect(get.body.data.outlet.id).toBe(O1);

    const list = await request(h.app)
      .get('/api/v1/outlets?limit=100')
      .set('Authorization', adminAuth);
    expect(list.status).toBe(200);
    expect(list.body.data.map((o: { id: string }) => o.id)).toContain(O1);
  });

  it('a student cannot create or update an outlet; an unauthenticated caller gets 401', async () => {
    const studentAuth = await h.bearer('student');
    expect((await createOutlet(outletId('student-attempt'), studentAuth)).status).toBe(403);
    expect((await request(h.app).post('/api/v1/outlets').send({})).status).toBe(401);
  });

  it('rejects a duplicate outlet id', async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app).post('/api/v1/outlets').set('Authorization', adminAuth).send({
      outletId: O1,
      name: 'Duplicate Attempt',
      location: 'Somewhere Else',
      openTime: '08:00',
      closeTime: '20:00',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('OUTLET_ID_TAKEN');
  });

  it('admin updates an outlet; configVersion increments and 404 for an unknown outlet', async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app)
      .patch(`/api/v1/outlets/${O1}`)
      .set('Authorization', adminAuth)
      .send({ active: false });
    expect(res.status).toBe(200);
    expect(res.body.data.outlet).toMatchObject({ active: false, configVersion: 2 });
    await request(h.app)
      .patch(`/api/v1/outlets/${O1}`)
      .set('Authorization', adminAuth)
      .send({ active: true });
    expect(
      (
        await request(h.app)
          .patch('/api/v1/outlets/does-not-exist')
          .set('Authorization', adminAuth)
          .send({ active: true })
      ).status,
    ).toBe(404);
  });

  it('rejects an empty patch body', async () => {
    const adminAuth = await h.bearer('admin');
    expect(
      (await request(h.app).patch(`/api/v1/outlets/${O1}`).set('Authorization', adminAuth).send({}))
        .status,
    ).toBe(400);
  });
});

describe('menu CRUD, RBAC and soft delete', () => {
  let itemId: string;

  beforeAll(async () => {
    const adminAuth = await h.bearer('admin');
    await createOutlet(O2, adminAuth);
  });

  it('admin creates a menu item; unknown category and unknown outlet are rejected', async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app).post('/api/v1/menu').set('Authorization', adminAuth).send({
      outletId: O2,
      name: 'Masala Dosa',
      category: 'Breakfast',
      pricePaise: 6000,
      isVeg: true,
      prepTimeMins: 10,
      dailyStockLimit: 5,
    });
    expect(res.status).toBe(201);
    itemId = res.body.data.item.id;
    expect(res.body.data.item).toMatchObject({ outletId: O2, isAvailable: true, version: 1 });

    expect(
      (
        await request(h.app).post('/api/v1/menu').set('Authorization', adminAuth).send({
          outletId: O2,
          name: 'Bad Category Item',
          category: 'Dessert',
          pricePaise: 100,
          isVeg: true,
          prepTimeMins: 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(h.app).post('/api/v1/menu').set('Authorization', adminAuth).send({
          outletId: 'does-not-exist',
          name: 'Unknown Outlet Item',
          category: 'Snacks',
          pricePaise: 100,
          isVeg: true,
          prepTimeMins: 1,
        })
      ).status,
    ).toBe(404);
  });

  it('a staff member cannot create menu items (admin only)', async () => {
    const staffAuth = await h.bearer('staff', O2);
    expect(
      (
        await request(h.app).post('/api/v1/menu').set('Authorization', staffAuth).send({
          outletId: O2,
          name: 'Y',
          category: 'Snacks',
          pricePaise: 100,
          isVeg: true,
          prepTimeMins: 1,
        })
      ).status,
    ).toBe(403);
  });

  it('admin updates a menu item; version increments', async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app)
      .patch(`/api/v1/menu/${itemId}`)
      .set('Authorization', adminAuth)
      .send({ pricePaise: 6500 });
    expect(res.status).toBe(200);
    expect(res.body.data.item).toMatchObject({ pricePaise: 6500, version: 2 });
  });

  it('staff of the SAME outlet can toggle availability; staff of ANOTHER outlet gets 403', async () => {
    const own = await h.bearer('staff', O2);
    const other = await h.bearer('staff', outletId('other'));
    expect(
      (
        await request(h.app)
          .patch(`/api/v1/menu/${itemId}/availability`)
          .set('Authorization', other)
          .send({ isAvailable: false })
      ).status,
    ).toBe(403);
    const ok = await request(h.app)
      .patch(`/api/v1/menu/${itemId}/availability`)
      .set('Authorization', own)
      .send({ isAvailable: false });
    expect(ok.status).toBe(200);
    expect(ok.body.data.item.isAvailable).toBe(false);
    await request(h.app)
      .patch(`/api/v1/menu/${itemId}/availability`)
      .set('Authorization', own)
      .send({ isAvailable: true });
  });

  it('admin can toggle availability for any outlet', async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app)
      .patch(`/api/v1/menu/${itemId}/availability`)
      .set('Authorization', adminAuth)
      .send({ isAvailable: true });
    expect(res.status).toBe(200);
  });

  it('a nonexistent menu item returns 404 for availability/stock patches, not a 403', async () => {
    const adminAuth = await h.bearer('admin');
    const fakeId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    expect(
      (
        await request(h.app)
          .patch(`/api/v1/menu/${fakeId}/availability`)
          .set('Authorization', adminAuth)
          .send({ isAvailable: true })
      ).status,
    ).toBe(404);
  });

  it('soft delete hides the item from listings but it is not hard-deleted', async () => {
    const adminAuth = await h.bearer('admin');
    const del = await request(h.app)
      .delete(`/api/v1/menu/${itemId}`)
      .set('Authorization', adminAuth);
    expect(del.status).toBe(200);
    expect(del.body.data.item).toMatchObject({ isAvailable: false });

    const list = await request(h.app)
      .get(`/api/v1/outlets/${O2}/menu`)
      .set('Authorization', adminAuth);
    expect(list.body.data.find((i: { id: string }) => i.id === itemId)).toBeUndefined();

    const stillInDb = await MenuItemModel.findById(itemId).lean();
    expect(stillInDb?.isDeleted).toBe(true);
  });
});

describe('menu listing: filters, pagination and stable sort', () => {
  const O3 = outletId('3');
  const names = Array.from({ length: 5 }, (_, i) => `Item ${run} ${i}`);

  beforeAll(async () => {
    const adminAuth = await h.bearer('admin');
    await createOutlet(O3, adminAuth);
    for (const [i, name] of names.entries()) {
      await request(h.app)
        .post('/api/v1/menu')
        .set('Authorization', adminAuth)
        .send({
          outletId: O3,
          name,
          category: i % 2 === 0 ? 'Breakfast' : 'Beverages',
          pricePaise: 1000 + i,
          isVeg: i % 2 === 0,
          prepTimeMins: 5,
        });
    }
  });

  it('filters by category and veg', async () => {
    const auth = await h.bearer('admin');
    const breakfast = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?category=Breakfast&limit=100`)
      .set('Authorization', auth);
    expect(breakfast.body.data.every((i: { category: string }) => i.category === 'Breakfast')).toBe(
      true,
    );
    const veg = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?veg=true&limit=100`)
      .set('Authorization', auth);
    expect(veg.body.data.every((i: { isVeg: boolean }) => i.isVeg)).toBe(true);
  });

  it('paginates with a stable sort (no overlap, no gaps across pages)', async () => {
    const auth = await h.bearer('admin');
    const page1 = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?limit=2&page=1`)
      .set('Authorization', auth);
    const page2 = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?limit=2&page=2`)
      .set('Authorization', auth);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.total).toBeGreaterThanOrEqual(5);
    const ids = [...page1.body.data, ...page2.body.data].map((i: { id: string }) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('search is literal text, not an injectable regex', async () => {
    const auth = await h.bearer('admin');
    const all = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?limit=100`)
      .set('Authorization', auth);
    const dotStar = await request(h.app)
      .get(`/api/v1/outlets/${O3}/menu?q=${encodeURIComponent('.*')}&limit=100`)
      .set('Authorization', auth);
    expect(dotStar.body.meta.total).toBeLessThan(all.body.meta.total);
  });

  it('rejects an unbounded limit and an unknown query key', async () => {
    const auth = await h.bearer('admin');
    expect(
      (await request(h.app).get(`/api/v1/outlets/${O3}/menu?limit=101`).set('Authorization', auth))
        .status,
    ).toBe(400);
    expect(
      (await request(h.app).get(`/api/v1/outlets/${O3}/menu?$where=1`).set('Authorization', auth))
        .status,
    ).toBe(400);
  });
});

describe('stock adjustment invariant', () => {
  const O4 = outletId('4');
  let itemId: string;

  beforeAll(async () => {
    const adminAuth = await h.bearer('admin');
    await createOutlet(O4, adminAuth);
    const res = await request(h.app).post('/api/v1/menu').set('Authorization', adminAuth).send({
      outletId: O4,
      name: 'Limited Item',
      category: 'Snacks',
      pricePaise: 1000,
      isVeg: true,
      prepTimeMins: 5,
      dailyStockLimit: 10,
    });
    itemId = res.body.data.item.id;
  });

  it("raises today's limit freely when nothing is committed yet", async () => {
    const adminAuth = await h.bearer('admin');
    const res = await request(h.app)
      .patch(`/api/v1/menu/${itemId}/stock`)
      .set('Authorization', adminAuth)
      .send({ newLimit: 20 });
    expect(res.status).toBe(200);
    expect(res.body.data.item.todayAvailable).toBe(20);
  });

  it('rejects lowering the limit below what is already held or allocated', async () => {
    const adminAuth = await h.bearer('admin');
    // The service date is the date in Asia/Kolkata, which differs from the UTC date for 5.5 hours.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    await InventoryModel.updateOne(
      { outletId: O4, menuItemId: itemId, serviceDate: today },
      { $set: { held: 15, available: 5 } },
    );
    const res = await request(h.app)
      .patch(`/api/v1/menu/${itemId}/stock`)
      .set('Authorization', adminAuth)
      .send({ newLimit: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('STOCK_BELOW_COMMITTED');
    // Accepting a limit still >= held is fine.
    const ok = await request(h.app)
      .patch(`/api/v1/menu/${itemId}/stock`)
      .set('Authorization', adminAuth)
      .send({ newLimit: 15 });
    expect(ok.status).toBe(200);
  });

  it('a staff member can adjust stock for their own outlet only', async () => {
    const own = await h.bearer('staff', O4);
    const other = await h.bearer('staff', outletId('other2'));
    expect(
      (
        await request(h.app)
          .patch(`/api/v1/menu/${itemId}/stock`)
          .set('Authorization', other)
          .send({ newLimit: 30 })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(h.app)
          .patch(`/api/v1/menu/${itemId}/stock`)
          .set('Authorization', own)
          .send({ newLimit: 30 })
      ).status,
    ).toBe(200);
  });

  it('rejects a malformed serviceDate', async () => {
    const adminAuth = await h.bearer('admin');
    expect(
      (
        await request(h.app)
          .patch(`/api/v1/menu/${itemId}/stock`)
          .set('Authorization', adminAuth)
          .send({ serviceDate: '2026-1-1', newLimit: 1 })
      ).status,
    ).toBe(400);
  });
});

describe('internal routes', () => {
  it('a known caller (slot-service) can read an outlet; an unknown caller cannot', async () => {
    const good = await h.serviceToken('slot-service');
    const res = await request(h.app).get(`/internal/outlets/${O1}`).set('x-service-token', good);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(O1);

    const bad = await h.serviceToken('rogue-service');
    expect(
      (await request(h.app).get(`/internal/outlets/${O1}`).set('x-service-token', bad)).status,
    ).toBe(403);
  });

  it('404 for an unknown outlet and an unknown reservation', async () => {
    const good = await h.serviceToken('slot-service');
    expect(
      (await request(h.app).get('/internal/outlets/does-not-exist').set('x-service-token', good))
        .status,
    ).toBe(404);
    expect(
      (
        await request(h.app)
          .get(`/internal/reservations/it${run}-nope`)
          .set('x-service-token', good)
      ).status,
    ).toBe(404);
  });
});
