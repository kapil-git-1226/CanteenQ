import type { CheckResult, Readiness } from '@canteenq/contracts';
import { HEADER_REQUEST_ID } from '@canteenq/contracts';

export interface DownstreamTarget {
  name: string;
  /** Base URL; empty or undefined means the service is not enabled in this deployment. */
  url: string | undefined;
}

/** Bounded read (2s default) of a downstream `/health/ready`. Never throws. */
export async function probeDownstream(
  target: DownstreamTarget,
  requestId: string,
  timeoutMs = 2_000,
  fetchImpl: typeof fetch = fetch,
): Promise<CheckResult> {
  if (!target.url) return { status: 'not_enabled' };
  const started = Date.now();
  try {
    const res = await fetchImpl(new URL('/health/ready', target.url), {
      headers: { [HEADER_REQUEST_ID]: requestId },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) return { status: 'down', latencyMs, error: `HTTP ${res.status}` };
    const body = (await res.json()) as Partial<Readiness>;
    return body.status === 'down' ? { status: 'down', latencyMs } : { status: 'up', latencyMs };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'unknown error',
    };
  }
}
