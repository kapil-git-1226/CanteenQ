import type { Logger } from '@canteenq/logger';
import { metrics, recordOutboxGauges, type OutboxRecord } from '@canteenq/messaging';
import type { Collection } from 'mongodb';
import type { SagaRepository } from '../repositories/saga.repository.js';

export interface WatchdogReport {
  active: number;
  compensating: number;
  stale: number;
  needsReview: number;
  oldestActiveAgeMs: number;
  outboxPending: number;
  outboxOldestAgeMs: number;
}

/**
 * Looks, never acts. Each pass refreshes the reliability gauges and logs an error (the alert) when
 * a saga is stale or needs review, so an operator is told about orders that did not converge by
 * themselves. Recovery itself stays with the recovery worker; this only makes stuck work visible.
 */
export class SagaWatchdog {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly sagas: SagaRepository,
    private readonly outbox: Collection<OutboxRecord>,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly staleMs: number,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.check();
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'saga watchdog pass failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** One pass. Returns what it saw (also used by tests). */
  async check(): Promise<WatchdogReport> {
    const now = this.clock();
    const [counts, outbox] = await Promise.all([
      this.sagas.healthCounts(now, this.staleMs),
      recordOutboxGauges(this.outbox, now),
    ]);
    metrics.set('saga_active', counts.active);
    metrics.set('saga_compensating', counts.compensating);
    metrics.set('saga_stale', counts.stale);
    metrics.set('saga_needs_review', counts.needsReview);
    metrics.set('saga_oldest_active_age_seconds', Math.round(counts.oldestActiveAgeMs / 1000));
    if (counts.stale > 0 || counts.needsReview > 0) {
      this.logger.error(
        { stale: counts.stale, needsReview: counts.needsReview, staleMs: this.staleMs },
        'ALERT: sagas are stale or need review; see docs/runbooks/stuck-saga.md',
      );
    }
    return {
      ...counts,
      outboxPending: outbox.pending,
      outboxOldestAgeMs: outbox.oldestAgeMs,
    };
  }
}
