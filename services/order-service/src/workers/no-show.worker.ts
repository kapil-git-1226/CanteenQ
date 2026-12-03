import { runInTransaction } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { metrics } from '@canteenq/messaging';
import { isNoShowDue } from '../domain/kitchen.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { OrderEventsService } from '../services/events.service.js';

/**
 * Marks READY orders as NO_SHOW once their pickup window ended and the grace period passed
 * (planning.md sections 5 and 8). The change is a compare-and-set from READY, so it can never
 * overwrite a pickup that won the race, and a second instance finds nothing to do. Nothing is
 * released: the food was prepared and the window was used, so stock and slot booking stay as they
 * are. The `order.no_show` event lets the auth service count the warning exactly once.
 */
export class NoShowWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly orders: OrderRepository,
    private readonly events: OrderEventsService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly graceMs: number,
    private readonly batchSize = 50,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        const n = await this.tick();
        if (n > 0) this.logger.info({ count: n }, 'orders marked no-show');
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'no-show pass failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** One bounded batch. Returns how many orders this pass actually marked. */
  async tick(): Promise<number> {
    const now = this.clock();
    const cutoff = new Date(now.getTime() - this.graceMs);
    const due = await this.orders.findNoShowCandidates(cutoff, this.batchSize);
    let marked = 0;
    for (const order of due) {
      if (!isNoShowDue(order.slotEndsAt, now, this.graceMs)) continue;
      const done = await runInTransaction(async (session) => {
        const next = await this.orders.transition(
          order._id.toString(),
          'READY',
          { status: 'NO_SHOW', note: 'Not collected in time', set: { noShowAt: now } },
          now,
          session,
        );
        if (next) await this.events.orderEvent('order.no_show', next, session);
        return next !== null;
      });
      if (done) {
        marked += 1;
        metrics.inc('orders_no_show_total');
      }
    }
    return marked;
  }
}
