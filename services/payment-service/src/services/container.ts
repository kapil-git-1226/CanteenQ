import type { Logger } from '@canteenq/logger';
import type { PaymentContext } from '../config/context.js';
import { outboxCollection } from '../db/collections.js';
import { PaymentEventsService } from './events.service.js';
import { PaymentService } from './payment.service.js';

/** Builds the service graph once so the routes, consumer and worker share one wiring. */
export function createPaymentServices(
  ctx: PaymentContext,
  logger: Logger,
  clock: () => Date = () => new Date(),
) {
  const events = new PaymentEventsService(outboxCollection());
  const payments = new PaymentService(ctx.provider, events, ctx.orders, ctx.tuning, logger, clock);
  return { events, payments };
}

export type PaymentServices = ReturnType<typeof createPaymentServices>;
