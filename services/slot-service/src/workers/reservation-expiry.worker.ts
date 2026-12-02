import { runInTransaction } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { SlotReservationService } from '../services/reservation.service.js';

/**
 * Expires HELD reservations past their deadline: each one flips to EXPIRED and returns its place
 * in one transaction. The `state: 'HELD'` guard in the repository means a concurrent confirm and
 * this worker can never both succeed for the same reservation (planning.md section 5).
 */
export class SlotReservationExpiryWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private running = false;

  constructor(
    private readonly reservations: SlotReservationService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly batchSize: number,
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        const count = await this.tick();
        if (count > 0) this.logger.info({ count }, 'expired slot reservations');
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'slot reservation expiry tick failed');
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
        const expired = await runInTransaction((session) => this.reservations.expireOne(session));
        if (!expired) break;
        count++;
      }
      return count;
    } finally {
      this.running = false;
    }
  }
}
