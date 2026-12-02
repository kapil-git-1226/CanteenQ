import { QUEUES } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import { startConsumer, type BrokerConnection, type RunningConsumer } from '@canteenq/messaging';
import type { OutletProjectionService } from '../../services/outlet-projection.service.js';

export interface OutletEventsDeps {
  projection: OutletProjectionService;
  logger: Logger;
}

/**
 * `outlet.updated` is a trigger, not the data: the handler fetches the current snapshot from the
 * catalog and applies it if it is not older than what is stored. Duplicate, delayed and reordered
 * events are therefore harmless, so no inbox record is needed. If the catalog is unreachable the
 * handler throws and the broker retries with backoff.
 */
export function startOutletEventsConsumer(
  conn: BrokerConnection,
  deps: OutletEventsDeps,
): Promise<RunningConsumer> {
  return startConsumer(conn, {
    queue: QUEUES.slotEvents,
    logger: deps.logger,
    handler: async (message) => {
      if (message.type !== 'outlet.updated') return;
      const result = await deps.projection.refresh(message.payload.outletId);
      deps.logger.info(
        { outletId: message.payload.outletId, result },
        'outlet projection refreshed',
      );
    },
  });
}
