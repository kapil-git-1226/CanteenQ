import { PAYMENT_EVENT_TYPES, QUEUES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  processOnce,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import { inboxCollection } from '../../db/collections.js';
import type { IncomingReply, SagaService } from '../../services/saga.service.js';

const CONSUMER_NAME = 'order-saga-replies';

export interface SagaRepliesDeps {
  saga: SagaService;
  logger: Logger;
}

/** The reply event types this service listens for, as routing keys on the events exchange. */
export const SAGA_REPLY_KEYS = [
  'slot.reserved',
  'slot.confirmed',
  'slot.released',
  'slot.expired',
  'slot.reservation_failed',
  'inventory.reserved',
  'inventory.confirmed',
  'inventory.released',
  'inventory.expired',
  'inventory.reservation_failed',
  ...PAYMENT_EVENT_TYPES,
] as const;

/** Map a broker message to the saga's reply type, or null for anything this saga ignores. */
export function toSagaReply(message: Message): { orderId: string; reply: IncomingReply } | null {
  switch (message.type) {
    case 'payment.initiated':
    case 'payment.captured':
    case 'payment.failed':
    case 'payment.unknown':
    case 'payment.refunded':
    case 'payment.refund_failed':
      return { orderId: message.payload.orderId, reply: { type: message.type } };
    case 'slot.reserved':
    case 'slot.confirmed':
    case 'slot.released':
    case 'slot.expired':
    case 'inventory.confirmed':
    case 'inventory.released':
    case 'inventory.expired':
      return { orderId: message.payload.orderId, reply: { type: message.type } };
    case 'slot.reservation_failed':
    case 'inventory.reservation_failed':
      return {
        orderId: message.payload.orderId,
        reply: { type: message.type, reasonCode: message.payload.reasonCode },
      };
    case 'inventory.reserved':
      return {
        orderId: message.payload.orderId,
        reply: {
          type: 'inventory.reserved',
          items: message.payload.items,
          totalPaise: message.payload.totalPaise,
        },
      };
    default:
      return null;
  }
}

/**
 * Applies each reply to its saga. The inbox record and every saga, order, token and outbox write
 * commit in one transaction, so a redelivered reply either finds the inbox record or finds the
 * saga already advanced, and changes nothing the second time.
 */
async function handleMessage(message: Message, deps: SagaRepliesDeps): Promise<void> {
  const mapped = toSagaReply(message);
  if (!mapped) return;
  const outcome = await processOnce(
    mongoose.connection.getClient(),
    inboxCollection(),
    CONSUMER_NAME,
    message.messageId,
    (session) => deps.saga.handleReply(mapped.reply, mapped.orderId, session),
  );
  if (outcome.duplicate) {
    deps.logger.info(
      { messageId: message.messageId, type: message.type },
      'duplicate reply, already processed',
    );
  }
}

export function startSagaRepliesConsumer(
  conn: BrokerConnection,
  deps: SagaRepliesDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.orderEvents,
    logger: deps.logger,
    handler: (message) => handleMessage(message, deps),
  });
}
