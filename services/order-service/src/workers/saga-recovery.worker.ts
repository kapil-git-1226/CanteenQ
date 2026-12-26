import { runInTransaction } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { metrics } from '@canteenq/messaging';
import type { SagaRepository } from '../repositories/saga.repository.js';
import type { SagaService } from '../services/saga.service.js';

/**
 * Resumes sagas whose reply is overdue. After a restart, a lost message or a slow step, this is
 * what moves an order on: it re-sends the unanswered command, or releases everything once the
 * checkout's deadline has passed. State lives in MongoDB, so no in-memory timer is relied on.
 */
export class SagaRecoveryWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private running = false;

  constructor(
    private readonly sagas: SagaRepository,
    private readonly service: SagaService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly batchSize: number,
    private readonly leaseMs = 30_000,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        const handled = await this.tick();
        if (handled > 0) this.logger.info({ handled }, 'recovered sagas');
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'saga recovery tick failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** One batch of overdue sagas; returns how many were acted on. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let handled = 0;
      for (let i = 0; i < this.batchSize; i++) {
        const saga = await this.sagas.leaseDue(this.clock(), this.leaseMs);
        if (!saga) break;
        try {
          const outcome = await runInTransaction((session) =>
            this.service.recoverOne(saga._id.toString(), session),
          );
          if (outcome !== 'noop') {
            handled += 1;
            metrics.inc('saga_recovery_actions_total', { outcome });
          }
          if (outcome === 'needs_review') {
            this.logger.error(
              { orderId: saga.orderId },
              'saga needs review: compensation unanswered',
            );
          }
        } catch (err) {
          metrics.inc('saga_recovery_errors_total');
          // Leave the lease to expire; the saga is retried on a later tick.
          this.logger.warn(
            { orderId: saga.orderId, err: (err as Error).message },
            'saga recovery failed for one saga',
          );
        }
      }
      return handled;
    } finally {
      this.running = false;
    }
  }
}
