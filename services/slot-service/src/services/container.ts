import type { Logger } from '@canteenq/logger';
import type { SlotContext } from '../config/context.js';
import { outboxCollection } from '../db/collections.js';
import { SlotReservationRepository } from '../repositories/reservation.repository.js';
import { SlotConfigRepository } from '../repositories/slot-config.repository.js';
import { SlotRepository } from '../repositories/slot.repository.js';
import { SlotEventsService } from './events.service.js';
import { OutletProjectionService } from './outlet-projection.service.js';
import { SlotReservationService } from './reservation.service.js';
import { SlotScheduleService } from './schedule.service.js';

/** Builds the service graph once so the HTTP routes, consumers and workers share one wiring. */
export function createSlotServices(
  ctx: SlotContext,
  logger: Logger,
  clock: () => Date = () => new Date(),
) {
  const configRepo = new SlotConfigRepository();
  const slotRepo = new SlotRepository();
  const reservationRepo = new SlotReservationRepository();
  const events = new SlotEventsService(outboxCollection());
  const projection = new OutletProjectionService(ctx.outlets, configRepo, logger);
  const schedule = new SlotScheduleService(configRepo, slotRepo, events, projection, clock);
  const reservations = new SlotReservationService(
    configRepo,
    slotRepo,
    reservationRepo,
    events,
    clock,
  );
  return { configRepo, slotRepo, reservationRepo, events, projection, schedule, reservations };
}

export type SlotServices = ReturnType<typeof createSlotServices>;
