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
import type { InventoryService } from '../../services/inventory.service.js';
import type { CatalogEventsService } from '../../services/events.service.js';

const CONSUMER_NAME = 'catalog-inventory-commands';

export interface InventoryCommandsDeps {
  inventoryService: InventoryService;
  events: CatalogEventsService;
  logger: Logger;
}

/**
 * Handles `inventory.reserve/confirm/release`. The reservation/stock mutation runs in its own
 * transaction inside `InventoryService` (already committed or rolled back by the time this
 * returns); the inbox record and the reply event are written together in a second transaction
 * here. If that second transaction fails and the message retries, `InventoryService` is
 * idempotent per orderId, so no stock is double-consumed (planning.md section 6).
 */
async function handleMessage(message: Message, deps: InventoryCommandsDeps): Promise<void> {
  const inbox = inboxCollection();
  const outcome = await processOnce(
    mongoose.connection.getClient(),
    inbox,
    CONSUMER_NAME,
    message.messageId,
    (session: ClientSession) => runCommand(message, deps, session),
  );
  if (outcome.duplicate) {
    deps.logger.info(
      { messageId: message.messageId, type: message.type },
      'duplicate command, already processed',
    );
  }
}

async function runCommand(
  message: Message,
  deps: InventoryCommandsDeps,
  session: ClientSession,
): Promise<void> {
  switch (message.type) {
    case 'inventory.reserve': {
      const { payload } = message;
      const result = await deps.inventoryService.reserve({
        orderId: payload.orderId,
        outletId: payload.outletId,
        serviceDate: payload.serviceDate,
        items: payload.items,
        expiresAt: new Date(payload.expiresAt),
      });
      if (result.ok) {
        await deps.events.reserved(
          result.reservation,
          session,
          message.correlationId,
          message.messageId,
        );
      } else {
        await deps.events.reservationFailed(
          payload.orderId,
          payload.outletId,
          result.reasonCode,
          result.message,
          session,
          message.correlationId,
          message.messageId,
        );
      }
      return;
    }
    case 'inventory.confirm': {
      const { payload } = message;
      const result = await deps.inventoryService.confirm(payload.orderId);
      if (result.ok) {
        await deps.events.confirmed(
          result.reservation,
          session,
          message.correlationId,
          message.messageId,
        );
      } else {
        await deps.events.reservationFailed(
          payload.orderId,
          undefined,
          result.reasonCode,
          result.message,
          session,
          message.correlationId,
          message.messageId,
        );
      }
      return;
    }
    case 'inventory.release': {
      const { payload } = message;
      const result = await deps.inventoryService.release(payload.orderId);
      await deps.events.released(
        payload.orderId,
        result.reservation?._id.toString(),
        result.reservation?.version ?? 1,
        session,
        message.correlationId,
        message.messageId,
      );
      return;
    }
    default:
      // Not a catalog command; ignore (should not be routed here given the queue bindings).
      return;
  }
}

export async function startInventoryCommandsConsumer(
  conn: BrokerConnection,
  deps: InventoryCommandsDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.catalogCommands,
    logger: deps.logger,
    handler: (message) => handleMessage(message, deps),
  });
}
