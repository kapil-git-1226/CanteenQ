import { COMMAND_ROUTING_KEYS, QUEUES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  processOnce,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import { inboxCollection } from '../../db/collections.js';
import { AttemptModel } from '../../models/attempt.model.js';
import type { PaymentService } from '../../services/payment.service.js';

const CONSUMER_NAME = 'payment-commands';

/** The commands this service owns, as routing keys on the direct commands exchange. */
export const PAYMENT_COMMAND_KEYS = [
  COMMAND_ROUTING_KEYS.paymentInitiate,
  COMMAND_ROUTING_KEYS.paymentRefund,
] as const;

export interface PaymentCommandsDeps {
  payments: PaymentService;
  logger: Logger;
}

/**
 * Each command and its inbox record commit in one transaction. The provider call that follows runs
 * after the commit, never inside it; if it fails, the reconciler picks the attempt up again.
 */
async function handleMessage(message: Message, deps: PaymentCommandsDeps): Promise<void> {
  const client = mongoose.connection.getClient();
  if (message.type === 'payment.initiate') {
    const p = message.payload;
    const outcome = await processOnce(
      client,
      inboxCollection(),
      CONSUMER_NAME,
      message.messageId,
      (s) => deps.payments.initiate(p, s),
    );
    if (outcome.duplicate) return;
    const attempt = await AttemptModel.findOne({ orderId: p.orderId, state: 'CREATING' })
      .select({ _id: 1 })
      .lean<{ _id: { toString(): string } }>()
      .exec();
    if (attempt) {
      await deps.payments.progressAttempt(attempt._id.toString()).catch((err: unknown) => {
        deps.logger.warn({ err: String(err) }, 'provider order creation deferred to reconciler');
      });
    }
    return;
  }
  if (message.type === 'payment.refund') {
    const p = message.payload;
    await processOnce(client, inboxCollection(), CONSUMER_NAME, message.messageId, (s) =>
      deps.payments.requestRefund(p.orderId, p.reason, s),
    );
  }
}

export function startPaymentCommandsConsumer(
  conn: BrokerConnection,
  deps: PaymentCommandsDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.paymentCommands,
    logger: deps.logger,
    handler: (message) => handleMessage(message, deps),
  });
}
