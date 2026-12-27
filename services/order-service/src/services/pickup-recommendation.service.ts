import {
  HEADER_REQUEST_ID,
  menuItemDtoSchema,
  slotDtoSchema,
  type PickupRecommendationRequest,
} from '@canteenq/contracts';
import { outgoingTraceHeaders } from '@canteenq/http-common';
import { z } from 'zod';
import { normalizeCart, type CartLine } from '../domain/checkout.js';
import { forecastKitchen } from '../domain/pickup-forecast.js';
import type { OrderRepository } from '../repositories/order.repository.js';

const PREP_LEAD_MS = 10 * 60_000;
const ordersLimit = 500; // listForKitchen limits its result to this many orders.
const menuResponse = z.object({ data: menuItemDtoSchema.array() });
const slotResponse = z.object({ data: slotDtoSchema.array() });

interface Options {
  catalogUrl: string;
  slotUrl: string;
  workers: number;
  minRemainingMs: number;
}

/** A read-only estimate. The checkout saga still owns stock and slot reservations. */
export class PickupRecommendationService {
  constructor(
    private readonly orders: Pick<OrderRepository, 'listForKitchen'>,
    private readonly options: Options,
    private readonly clock: () => Date,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async recommend(
    input: PickupRecommendationRequest,
    authorization: string,
    requestId: string,
  ): Promise<string | null> {
    const cart = normalizeCart(input.items);
    const outletPath = `/api/v1/outlets/${encodeURIComponent(input.outletId)}`;
    const date = encodeURIComponent(input.serviceDate);
    const [menu, windows, orders] = await Promise.all([
      this.read(
        new URL(`${outletPath}/menu?limit=100`, this.options.catalogUrl),
        authorization,
        requestId,
      ).then((body) => menuResponse.parse(body).data),
      this.read(
        new URL(`${outletPath}/slots?date=${date}`, this.options.slotUrl),
        authorization,
        requestId,
      ).then((body) => slotResponse.parse(body).data),
      this.orders.listForKitchen(input.outletId, input.serviceDate, [
        'PENDING_CHECKOUT',
        'PLACED',
        'ACCEPTED',
        'PREPARING',
      ]),
    ]);

    if (orders.length >= ordersLimit) return null;
    const dishes = new Map(menu.map((item) => [item.id, item]));
    const prepMinutes = (items: CartLine[]): number | null => {
      let duration = 0;
      for (const item of items) {
        const dish = dishes.get(item.menuItemId);
        if (!dish || dish.outletId !== input.outletId) return null;
        duration += dish.prepTimeMins * item.qty;
      }
      return duration;
    };
    if (cart.some((item) => !dishes.get(item.menuItemId)?.isAvailable)) return null;
    const cartMinutes = prepMinutes(cart);
    if (cartMinutes === null) return null;

    const now = this.clock().getTime();
    const backlog = [];
    for (const order of orders) {
      const duration = prepMinutes(order.items);
      if (duration === null) return null;
      const preparing = order.status === 'PREPARING';
      backlog.push({
        id: order._id.toString(),
        requestedAt: preparing ? Number.NEGATIVE_INFINITY : order.createdAt.getTime(),
        prepReleaseAt: preparing ? now : Math.max(now, order.slotStartsAt.getTime() - PREP_LEAD_MS),
        prepMinutes: duration,
        deadline: order.slotEndsAt.getTime(),
      });
    }
    const baseline = new Map(
      forecastKitchen(backlog, this.options.workers).map((job) => [job.id, job.readyAt]),
    );

    for (const slot of windows.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))) {
      if (
        !slot.bookable ||
        slot.outletId !== input.outletId ||
        slot.serviceDate !== input.serviceDate ||
        Date.parse(slot.bookingClosesAt) - now < this.options.minRemainingMs
      )
        continue;

      const candidate = {
        id: '',
        requestedAt: now,
        prepReleaseAt: Math.max(now, Date.parse(slot.startsAt) - PREP_LEAD_MS),
        prepMinutes: cartMinutes,
        deadline: Date.parse(slot.endsAt),
      };
      const forecast = forecastKitchen([...backlog, candidate], this.options.workers);
      if (
        forecast.every((job) => {
          const previous = baseline.get(job.id);
          // A job already forecast late does not block a recommendation unless it gets later.
          return previous !== undefined && previous >= job.deadline
            ? job.readyAt <= previous
            : job.readyAt < job.deadline;
        })
      )
        return slot.id;
    }
    return null;
  }

  private async read(url: URL, authorization: string, requestId: string): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      headers: { authorization, [HEADER_REQUEST_ID]: requestId, ...outgoingTraceHeaders() },
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) throw new Error(`Pickup forecast lookup failed: HTTP ${res.status}`);
    return res.json();
  }
}
