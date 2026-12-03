import { QUEUES } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import {
  metrics,
  startConsumer,
  type BrokerConnection,
  type RunningConsumer,
} from '@canteenq/messaging';
import { toEmissions, type Emission } from '../domain/emissions.js';

/**
 * Consumes sanitized domain events and turns them into socket invalidations. There is no inbox
 * and no database on purpose: an invalidation delivered twice makes a client refetch twice, and
 * one that is lost is repaired by the refetch every client does when it reconnects.
 */
export function startNotificationConsumer(
  conn: BrokerConnection,
  deps: { logger: Logger; emit: (e: Emission[]) => void },
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.notificationEvents,
    logger: deps.logger,
    handler: async (message) => {
      const emissions = toEmissions(message);
      if (emissions.length === 0) return;
      deps.emit(emissions);
      metrics.inc('notifications_consumed_total', { type: message.type });
    },
  });
}
