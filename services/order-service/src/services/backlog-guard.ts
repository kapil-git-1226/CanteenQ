import { AppError } from '@canteenq/http-common';
import { metrics, oldestPendingAgeMs, pendingCount, type OutboxRecord } from '@canteenq/messaging';
import type { Collection } from 'mongodb';

export interface BacklogLimits {
  maxPending: number;
  maxAgeMs: number;
}

/**
 * Bounded backlog admission (planning.md section 6). A checkout is accepted as pending only while
 * its commands can be stored durably and the relay is keeping up. When the broker has been
 * unreachable long enough for the outbox to pile up, new checkouts get 503 and try again later,
 * instead of piling up work that cannot start. Orders already accepted are not affected.
 */
export class BacklogGuard {
  constructor(
    private readonly outbox: Collection<OutboxRecord>,
    private readonly limits: BacklogLimits,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async admit(): Promise<void> {
    const [pending, ageMs] = await Promise.all([
      pendingCount(this.outbox),
      oldestPendingAgeMs(this.outbox, this.clock()),
    ]);
    if (pending > this.limits.maxPending || ageMs > this.limits.maxAgeMs) {
      metrics.inc('checkout_rejected_total', { reason: 'backlog' });
      throw AppError.unavailable('Orders are delayed right now, please try again in a minute');
    }
  }
}
