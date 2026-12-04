import { AnalyticsRepository } from '../repositories/analytics.repository.js';
import { AnalyticsService } from './analytics.service.js';
import { ProjectorService } from './projector.service.js';

/** Builds the service graph once so the routes, consumer and CLIs share one wiring. */
export function createAnalyticsServices(
  defaultRangeDays: number,
  clock: () => Date = () => new Date(),
) {
  const repo = new AnalyticsRepository();
  const projector = new ProjectorService(clock);
  const analytics = new AnalyticsService(repo, defaultRangeDays, clock);
  return { repo, projector, analytics };
}

export type AnalyticsServices = ReturnType<typeof createAnalyticsServices>;
