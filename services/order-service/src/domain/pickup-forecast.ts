export interface PrepJob {
  requestedAt: number;
  prepReleaseAt: number;
  prepMinutes: number;
}

/** FIFO with one worker per order. Each worker handles one job at a time. */
export function forecastKitchen<T extends PrepJob>(
  jobs: readonly T[],
  workerCount: number,
): (T & { readyAt: number })[] {
  const workers = Array<number>(workerCount).fill(0);
  return [...jobs]
    .sort((a, b) => a.prepReleaseAt - b.prepReleaseAt || a.requestedAt - b.requestedAt)
    .map((job) => {
      const nextAvailable = Math.min(...workers);
      const readyAt = Math.max(job.prepReleaseAt, nextAvailable) + job.prepMinutes * 60_000;
      workers[workers.indexOf(nextAvailable)] = readyAt;
      return { ...job, readyAt };
    });
}
