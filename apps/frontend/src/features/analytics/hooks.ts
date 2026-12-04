import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import { getNoShows, getOverview, getPeakHours, getStatus, getTopItems, getWaitTimes } from './api';
import type {
  Filters,
  NoShows,
  Overview,
  PeakHours,
  ProjectionStatus,
  TopItems,
  WaitTimes,
} from './types';

export interface Dashboard {
  overview: Overview;
  peak: PeakHours;
  items: TopItems;
  wait: WaitTimes;
  noShows: NoShows;
  status: ProjectionStatus;
}

export interface DashboardState {
  status: 'loading' | 'ready' | 'error';
  data: Dashboard | null;
  error: string | null;
  reload: () => void;
}

/** How often the page re-reads, so the freshness line and the numbers keep up with new events. */
const REFRESH_MS = 30_000;

/**
 * Loads every panel for the chosen filters together, so the charts always describe the same range.
 * It keeps the last good numbers on screen while a refresh runs or fails: stale is shown as stale
 * (the freshness line carries its own timestamp), not replaced by a blank page.
 */
export function useDashboard(filters: Filters): DashboardState {
  const [state, setState] = useState<Omit<DashboardState, 'reload'>>({
    status: 'loading',
    data: null,
    error: null,
  });
  const [nonce, setNonce] = useState(0);
  const { outletId, from, to, data } = filters;

  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const f: Filters = { outletId, from, to, data };
    const load = async () => {
      try {
        const [overview, peak, items, wait, noShows, status] = await Promise.all([
          getOverview(f, ctrl.signal),
          getPeakHours(f, ctrl.signal),
          getTopItems(f, ctrl.signal),
          getWaitTimes(f, ctrl.signal),
          getNoShows(f, ctrl.signal),
          getStatus(ctrl.signal),
        ]);
        setState({
          status: 'ready',
          data: { overview, peak, items, wait, noShows, status },
          error: null,
        });
      } catch (err) {
        if (axios.isCancel(err)) return;
        setState((s) => ({
          status: s.data ? 'ready' : 'error',
          data: s.data,
          error: toApiError(err).message,
        }));
      }
      if (!ctrl.signal.aborted) timer = setTimeout(() => void load(), REFRESH_MS);
    };
    setState((s) => ({ ...s, status: s.data ? 'ready' : 'loading' }));
    void load();
    return () => {
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [outletId, from, to, data, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
