import type { Logger } from '@canteenq/logger';
import { metrics } from '@canteenq/messaging';
import type { PaymentService } from '../services/payment.service.js';

/**
 * Settles whatever the live path left open (planning.md section 8, payment worker): provider
 * orders not yet created, payments the provider holds but never told us about, refunds not yet
 * confirmed. All state is in MongoDB, so a restart loses nothing.
 */
export class ReconcileWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private running = false;

  constructor(
    private readonly payments: PaymentService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly batchSize = 20,
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (err) {
        metrics.inc('payment_reconcile_errors_total');
        this.logger.error({ err: (err as Error).message }, 'payment reconcile tick failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** One pass; returns how many records were worked. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const done = await this.payments.reconcileOnce(this.batchSize);
      metrics.inc('payment_reconcile_records_total', { kind: 'attempt' }, done.attempts);
      metrics.inc('payment_reconcile_records_total', { kind: 'sync' }, done.synced);
      metrics.inc('payment_reconcile_records_total', { kind: 'refund' }, done.refunds);
      const review = await this.payments.reviewCounts();
      metrics.set('payment_attempts_in_doubt', review.attemptsInDoubt);
      metrics.set('payment_refunds_needing_review', review.refundsNeedingReview);
      return done.attempts + done.synced + done.refunds;
    } finally {
      this.running = false;
    }
  }
}
