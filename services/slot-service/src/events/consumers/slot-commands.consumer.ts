import { QUEUES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  processOnce,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import type { ClientSession } from 'mongoose';
import { inboxCollection } from '../../db/collections.js';
import type { SlotReservationService } from '../../services/reservation.service.js';

const CONSUMER_NAME = 'slot-commands';

export interface SlotCommandsDeps {
  reservations: SlotReservationService;
  logger: Logger;
}

/**
 * Handles `slot.reserve/confirm/release`. The inbox record, the counter and reservation changes
 * and the reply events all commit in one transaction, so a redelivered command either finds the
 * inbox record or finds the unchanged state and produces the same answer (at-least-once delivery
 * with effectively-once effects).
 */
async function handleMessage(message: Message, deps: SlotCommandsDeps): Promise<void> {
  if (
    message.type !== 'slot.reserve' &&
    message.type !== 'slot.confirm' &&
    message.type !== 'slot.release'
  ) {
    return; // not a slot command; the queue bindings should never route one here
  }
  const ctx = { correlationId: message.correlationId, causationId: message.messageId };
  const outcome = await processOnce(
    mongoose.connection.getClient(),
    inboxCollection(),
    CONSUMER_NAME,
    message.messageId,
    async (session: ClientSession) => {
      switch (message.type) {
        case 'slot.reserve':
          await deps.reservations.reserve(
            {
              orderId: message.payload.orderId,
              outletId: message.payload.outletId,
              slotId: message.payload.slotId,
              expiresAt: new Date(message.payload.expiresAt),
            },
            session,
            ctx,
          );
          return;
        case 'slot.confirm':
          await deps.reservations.confirm(message.payload.orderId, session, ctx);
          return;
        case 'slot.release':
          await deps.reservations.release(message.payload.orderId, session, ctx);
          return;
      }
    },
  );
  if (outcome.duplicate) {
    deps.logger.info(
      { messageId: message.messageId, type: message.type },
      'duplicate command, already processed',
    );
  }
}

export function startSlotCommandsConsumer(
  conn: BrokerConnection,
  deps: SlotCommandsDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.slotCommands,
    logger: deps.logger,
    handler: (message) => handleMessage(message, deps),
  });
}
