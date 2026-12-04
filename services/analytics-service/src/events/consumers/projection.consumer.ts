import { QUEUES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  processOnce,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import { inboxCollection } from '../../db/collections.js';
import type { ProjectorService } from '../../services/projector.service.js';

const CONSUMER_NAME = 'analytics-projection';

export interface ProjectionDeps {
  projector: ProjectorService;
  logger: Logger;
}

/**
 * Applies each owner event to the facts. The inbox record and the fact commit together, and the
 * fact writes are version-guarded, so a redelivered or reordered message changes nothing. A
 * message this projection does not use is acknowledged and ignored.
 */
async function handleMessage(message: Message, deps: ProjectionDeps): Promise<void> {
  const outcome = await processOnce(
    mongoose.connection.getClient(),
    inboxCollection(),
    CONSUMER_NAME,
    message.messageId,
    (session) => deps.projector.applyMessage(message, { session }),
  );
  if (outcome.duplicate) {
    deps.logger.debug({ messageId: message.messageId }, 'duplicate event, already projected');
  }
}

export function startProjectionConsumer(
  conn: BrokerConnection,
  deps: ProjectionDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.analyticsEvents,
    logger: deps.logger,
    handler: (message) => handleMessage(message, deps),
  });
}
