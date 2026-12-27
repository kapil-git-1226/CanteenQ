import type { OrderContext } from '../config/context.js';
import { outboxCollection } from '../db/collections.js';
import { CounterRepository } from '../repositories/counter.repository.js';
import { OrderRepository } from '../repositories/order.repository.js';
import { SagaRepository } from '../repositories/saga.repository.js';
import { BacklogGuard } from './backlog-guard.js';
import { CheckoutService } from './checkout.service.js';
import { OrderEventsService } from './events.service.js';
import { PickupRecommendationService } from './pickup-recommendation.service.js';
import { KitchenService } from './kitchen.service.js';
import { SagaService } from './saga.service.js';

/** Builds the service graph once so the routes, consumer and worker share one wiring. */
export function createOrderServices(ctx: OrderContext, clock: () => Date = () => new Date()) {
  const { config } = ctx;
  const orders = new OrderRepository();
  const sagas = new SagaRepository();
  const counters = new CounterRepository();
  const events = new OrderEventsService(outboxCollection());
  const checkout = new CheckoutService(
    orders,
    sagas,
    events,
    ctx.slots,
    {
      checkoutDeadlineMs: config.checkoutDeadlineMs,
      checkoutMinRemainingMs: config.checkoutMinRemainingMs,
      sagaStepTimeoutMs: config.sagaStepTimeoutMs,
    },
    clock,
    // Real time on purpose: outbox rows are stamped with the wall clock, not the injected one.
    new BacklogGuard(outboxCollection(), {
      maxPending: config.outboxMaxPending,
      maxAgeMs: config.outboxMaxAgeMs,
    }),
  );
  const saga = new SagaService(
    orders,
    sagas,
    counters,
    events,
    {
      pickupCodeSecret: config.pickupCodeSecret,
      stepTimeoutMs: config.sagaStepTimeoutMs,
      maxAttempts: config.sagaMaxAttempts,
    },
    clock,
  );
  const kitchen = new KitchenService(orders, events, clock);
  const pickupRecommendation = ctx.pickupForecast
    ? new PickupRecommendationService(
        orders,
        { ...ctx.pickupForecast, minRemainingMs: config.checkoutMinRemainingMs },
        clock,
      )
    : null;
  return { orders, sagas, counters, events, checkout, saga, kitchen, pickupRecommendation };
}

export type OrderServices = ReturnType<typeof createOrderServices>;
