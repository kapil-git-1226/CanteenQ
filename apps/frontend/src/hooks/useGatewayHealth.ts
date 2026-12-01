import { useCallback, useEffect, useState } from 'react';
import { API_URL } from '../lib/env';

export type ServiceStatus = 'up' | 'down' | 'not_enabled';

export type HealthState =
  | { phase: 'loading' }
  | { phase: 'ready'; checks: Record<string, ServiceStatus> }
  | { phase: 'error'; message: string };

interface HealthBody {
  success: boolean;
  data?: { checks: Record<string, { status: ServiceStatus }> };
  error?: { message: string; details?: { checks?: Record<string, { status: ServiceStatus }> } };
}

/** Reads the gateway aggregate health. Loading, success and error-with-retry are all explicit. */
export function useGatewayHealth(fetchImpl: typeof fetch = fetch) {
  const [state, setState] = useState<HealthState>({ phase: 'loading' });

  const load = useCallback(async () => {
    setState({ phase: 'loading' });
    try {
      const res = await fetchImpl(`${API_URL}/health`, { signal: AbortSignal.timeout(4_000) });
      const body = (await res.json()) as HealthBody;
      const checks = body.data?.checks ?? body.error?.details?.checks;
      if (res.ok && checks) {
        setState({
          phase: 'ready',
          checks: Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, v.status])),
        });
      } else {
        setState({
          phase: 'error',
          message: body.error?.message ?? `Gateway returned ${res.status}`,
        });
      }
    } catch {
      setState({ phase: 'error', message: 'Gateway is unreachable' });
    }
  }, [fetchImpl]);

  useEffect(() => {
    void load();
  }, [load]);

  return { state, retry: load };
}
