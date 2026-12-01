import type { CheckResult, HealthStatus, Readiness } from '@canteenq/contracts';
import { Router } from 'express';
import type { Lifecycle } from './lifecycle.js';

export interface ReadinessCheck {
  name: string;
  /** Resolve when healthy, reject (or throw) otherwise. */
  check: () => Promise<void>;
  /** When true, a failure marks the service `degraded` (still ready) instead of `down`. */
  optional?: boolean;
}

const CHECK_TIMEOUT_MS = 2_000;

async function runCheck(c: ReadinessCheck): Promise<CheckResult> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      c.check(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('check timed out')), CHECK_TIMEOUT_MS);
      }),
    ]);
    return { status: 'up', latencyMs: Date.now() - started };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'unknown error',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function evaluateReadiness(
  service: string,
  checks: ReadinessCheck[],
): Promise<Readiness> {
  const results = await Promise.all(checks.map(async (c) => [c, await runCheck(c)] as const));
  const out: Record<string, CheckResult> = {};
  let status: HealthStatus = 'ok';
  for (const [c, r] of results) {
    out[c.name] = r;
    if (r.status === 'down') {
      if (c.optional) {
        if (status === 'ok') status = 'degraded';
      } else {
        status = 'down';
      }
    }
  }
  return { status, service, checks: out };
}

/** `/health/live`: process is up. `/health/ready`: dependencies usable (503 when not). */
export function createHealthRouter(
  service: string,
  checks: ReadinessCheck[],
  lifecycle?: Lifecycle,
): Router {
  const router = Router();
  router.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', service });
  });
  router.get('/health/ready', async (_req, res) => {
    if (lifecycle?.isShuttingDown) {
      res.status(503).json({ status: 'down', service, checks: {}, reason: 'shutting_down' });
      return;
    }
    const readiness = await evaluateReadiness(service, checks);
    res.status(readiness.status === 'down' ? 503 : 200).json(readiness);
  });
  return router;
}
