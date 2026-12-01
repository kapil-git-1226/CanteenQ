import type { Logger } from '@canteenq/logger';

export interface RetryOptions {
  name: string;
  logger: Logger;
  /** Maximum attempts; `Infinity` retries until `signal` aborts. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  /** Test hook. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter. Used for dependency connection at startup. */
export function backoffDelay(
  attempt: number,
  base: number,
  max: number,
  random: () => number,
): number {
  const ceiling = Math.min(max, base * 2 ** (attempt - 1));
  return Math.floor(random() * ceiling) + Math.min(base, ceiling) / 2;
}

export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const max = options.maxAttempts ?? 30;
  const base = options.baseDelayMs ?? 500;
  const cap = options.maxDelayMs ?? 10_000;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= max || options.signal?.aborted) throw err;
      const delay = backoffDelay(attempt, base, cap, random);
      options.logger.warn(
        { attempt, delayMs: delay, err: err instanceof Error ? err.message : String(err) },
        `${options.name} not available, retrying`,
      );
      await sleep(delay);
    }
  }
}
