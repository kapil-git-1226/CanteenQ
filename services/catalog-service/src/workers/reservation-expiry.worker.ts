import { runInTransaction } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { InventoryRepository } from '../repositories/inventory.repository.js';
import type { ReservationRepository } from '../repositories/reservation.repository.js';
import type { CatalogEventsService } from '../services/events.service.js';

/**
 * Expires HELD reservations past their deadline: flips state and returns held stock to available
 * in one transaction, then enqueues `inventory.expired`. The CAS filter (`state: 'HELD'`) means a
 * concurrent confirm and this worker can never both succeed for the same reservation
 * (planning.md section 5: "Expiry and confirmation cannot both succeed").
 */
export class ReservationExpiryWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private running = false;

  constructor(
    private readonly reservations: ReservationRepository,
    private readonly inventory: InventoryRepository,
    private readonly events: CatalogEventsService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly batchSize: number,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        const count = await this.tick();
        if (count > 0) this.logger.info({ count }, 'expired reservations');
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'reservation expiry tick failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Processes one batch; returns the number of reservations expired. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let count = 0;
      for (let i = 0; i < this.batchSize; i++) {
        const expired = await this.expireOne();
        if (!expired) break;
        count++;
      }
      return count;
    } finally {
      this.running = false;
    }
  }

  private expireOne(): Promise<boolean> {
    return runInTransaction(async (session) => {
      const now = this.clock();
      const before = await this.reservations.expireOneDue(now, session);
      if (!before) return false;
      for (const item of before.items) {
        await this.inventory.releaseHeld(
          before.outletId,
          item.menuItemId,
          before.serviceDate ?? '',
          item.qty,
          session,
        );
      }
      await this.events.expired(before, session);
      return true;
    });
  }
}
