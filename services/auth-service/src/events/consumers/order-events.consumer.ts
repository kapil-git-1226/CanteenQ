import { QUEUES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  processOnce,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import { inboxCollection, noShowLogCollection } from '../../db/collections.js';
import { UserModel } from '../../models/user.model.js';

const CONSUMER_NAME = 'auth-order-events';
const OBJECT_ID = /^[0-9a-f]{24}$/i;

/** Order events this service reacts to. Only no-shows matter to identity (a warning count). */
export const AUTH_ORDER_EVENT_KEYS = ['order.no_show'] as const;

export interface OrderEventsDeps {
  logger: Logger;
  clock?: () => Date;
}

/**
 * Count one no-show warning for the student. Idempotent twice over: the inbox ignores a
 * redelivered message, and the per-order `noShowLog` unique index ignores a second event for the
 * same order. Both writes and the counter share one transaction. Nothing here blocks the user:
 * blocking stays an admin decision (planning.md section 1).
 */
export async function handleOrderEvent(
  message: Message,
  deps: OrderEventsDeps,
): Promise<'counted' | 'duplicate' | 'ignored'> {
  if (message.type !== 'order.no_show') return 'ignored';
  const { orderId, userId } = message.payload;
  if (!OBJECT_ID.test(userId)) {
    deps.logger.warn({ orderId }, 'no-show for a user id that is not an account, ignored');
    return 'ignored';
  }
  const now = (deps.clock ?? (() => new Date()))();
  const outcome = await processOnce(
    mongoose.connection.getClient(),
    inboxCollection(),
    CONSUMER_NAME,
    message.messageId,
    async (session) => {
      await noShowLogCollection().insertOne({ orderId, userId, recordedAt: now }, { session });
      await UserModel.updateOne({ _id: userId }, { $inc: { noShowCount: 1 } }, { session });
    },
  );
  return outcome.duplicate ? 'duplicate' : 'counted';
}

export function startOrderEventsConsumer(
  conn: BrokerConnection,
  deps: OrderEventsDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.authEvents,
    logger: deps.logger,
    handler: async (message) => {
      await handleOrderEvent(message, deps);
    },
  });
}
