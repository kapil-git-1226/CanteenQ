import type { Logger } from '@canteenq/logger';
import type { SlotScheduleService } from '../services/schedule.service.js';

/**
 * Keeps the next `days` service dates generated for every active outlet. It runs on a short
 * interval rather than once a night: generation is an idempotent upsert on the unique
 * (outlet, date, start) index, so repeating it is cheap, a missed night heals on the next tick,
 * and two instances running together cannot create duplicates.
 */
export class SlotGenerationWorker {
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private running = false;

  constructor(
    private readonly schedule: SlotScheduleService,
    private readonly logger: Logger,
    private readonly intervalMs: number,
    private readonly days: number,
  ) {}

  start(): void {
    const loop = async () => {
      if (this.stopped) return;
      try {
        const { outlets, created } = await this.tick();
        if (created > 0) this.logger.info({ outlets, created }, 'generated slots');
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'slot generation tick failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), this.intervalMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  async tick(): Promise<{ outlets: number; created: number }> {
    if (this.running) return { outlets: 0, created: 0 };
    this.running = true;
    try {
      return await this.schedule.generateForAllActive(this.days);
    } finally {
      this.running = false;
    }
  }
}
