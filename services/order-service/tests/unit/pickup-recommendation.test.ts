import type { MenuItemDto, SlotDto } from '@canteenq/contracts';
import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import type { OrderRecord } from '../../src/models/order.model.js';
import { PickupRecommendationService } from '../../src/services/pickup-recommendation.service.js';

const outletId = 'tower-mess';
const serviceDate = '2030-06-10';
const dishId = 'a'.repeat(24);
const backlogDishId = 'b'.repeat(24);
const now = new Date(`${serviceDate}T11:45:00Z`);

function dish(id: string, prepTimeMins: number): MenuItemDto {
  return {
    id,
    outletId,
    name: 'Test dish',
    description: '',
    category: 'Lunch',
    imageUrl: null,
    pricePaise: 100,
    isVeg: true,
    isAvailable: true,
    dailyStockLimit: null,
    prepTimeMins,
    version: 1,
  };
}

function slot(id: string, start: string, end: string, cutoff: string): SlotDto {
  return {
    id,
    outletId,
    serviceDate,
    startTime: start,
    endTime: end,
    startsAt: `${serviceDate}T${start}:00Z`,
    endsAt: `${serviceDate}T${end}:00Z`,
    bookingClosesAt: `${serviceDate}T${cutoff}:00Z`,
    capacity: 10,
    held: 0,
    booked: 0,
    remaining: 10,
    status: 'open',
    crowd: 'quiet',
    bookable: true,
    unavailableReason: null,
    version: 1,
  };
}

const first = slot('first', '12:00', '12:15', '11:50');
const second = slot('second', '12:15', '12:30', '12:05');
const backlogOrder = {
  _id: new Types.ObjectId(),
  items: [{ menuItemId: backlogDishId, qty: 1 }],
  createdAt: new Date(`${serviceDate}T11:30:00Z`),
  status: 'PLACED',
  slotStartsAt: new Date(first.startsAt),
  slotEndsAt: new Date(first.endsAt),
} as OrderRecord;

function makeForecast(orders: OrderRecord[], windows = [second, first]) {
  const menu = [dish(dishId, 8), dish(backlogDishId, 20)];
  const source: typeof fetch = async (url) =>
    Response.json({ data: new URL(String(url)).hostname === 'catalog' ? menu : windows });
  return new PickupRecommendationService(
    { listForKitchen: async () => orders },
    { catalogUrl: 'http://catalog', slotUrl: 'http://slots', workers: 1, minRemainingMs: 60_000 },
    () => now,
    source,
  );
}

describe('pickup recommendation', () => {
  const input = { outletId, serviceDate, items: [{ menuItemId: dishId, qty: 1 }] };

  it('recommends the earliest bookable slot even if the source sends it out of order', async () => {
    await expect(makeForecast([]).recommend(input, 'Bearer test', 'req')).resolves.toBe(first.id);
  });

  it('skips an early window when its kitchen backlog would make the order late', async () => {
    await expect(makeForecast([backlogOrder]).recommend(input, 'Bearer test', 'req')).resolves.toBe(
      second.id,
    );
  });

  it('keeps the existing bookings on time when a cart would delay them', async () => {
    const futureOrder = {
      ...backlogOrder,
      slotStartsAt: new Date(second.startsAt),
      slotEndsAt: new Date(second.endsAt),
    };
    await expect(
      makeForecast([futureOrder]).recommend(
        { ...input, items: [{ menuItemId: dishId, qty: 3 }] },
        'Bearer test',
        'req',
      ),
    ).resolves.toBeNull();
  });

  it('leaves fixed-capacity booking available when no workload-aware window fits', async () => {
    await expect(
      makeForecast([backlogOrder], [first]).recommend(input, 'Bearer test', 'req'),
    ).resolves.toBeNull();
  });
});
