import {
  checkoutAcceptedSchema,
  menuItemDtoSchema,
  orderDtoSchema,
  slotDtoSchema,
} from '@canteenq/contracts';
import { expect, it } from 'vitest';
import { call, checkout, createFixture, login, settle } from './helpers.js';

it('keeps the catalog, slot, and order contracts at the gateway boundary', async () => {
  const admin = await login('admin@canteenq.local');
  const student = await login('student1@canteenq.local');
  const fixture = await createFixture(admin, 'contracts');
  const menu = await call('GET', `/outlets/${fixture.outletId}/menu`, student);
  expect(menu.status).toBe(200);
  const items = menuItemDtoSchema.array().parse(menu.body.data);
  expect(items.find((item) => item.id === fixture.itemId)?.pricePaise).toBe(2500);

  const slots = await call(
    'GET',
    `/outlets/${fixture.outletId}/slots?date=${fixture.serviceDate}`,
    student,
  );
  expect(slots.status).toBe(200);
  const windows = slotDtoSchema.array().parse(slots.body.data);
  const slot = windows.find((item) => item.id === fixture.slotIds[0]);
  expect(slot?.bookable).toBe(true);
  const submitted = await checkout(student, {
    outletId: fixture.outletId,
    slotId: slot!.id,
    items: [{ menuItemId: fixture.itemId, qty: 1 }],
  });
  expect(submitted.status).toBe(202);
  const accepted = checkoutAcceptedSchema.parse(submitted.body.data);
  const order = orderDtoSchema.parse(await settle(student, accepted.orderId));
  expect(order).toMatchObject({ status: 'PLACED', totalPaise: 2500 });
  expect(order.pickupCode).toEqual(expect.any(String));
});
