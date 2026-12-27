import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import { listMenu, listOutlets } from './api';
import type { MenuFilters, MenuItem, Outlet } from './types';

export type LoadStatus = 'loading' | 'ready' | 'error';

/** Debounce a fast-changing value (search box) so each keystroke does not hit the API. */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export function useOutlets(load = listOutlets): {
  status: LoadStatus;
  outlets: Outlet[];
  error: string | null;
} {
  const [state, setState] = useState<{
    status: LoadStatus;
    outlets: Outlet[];
    error: string | null;
  }>({ status: 'loading', outlets: [], error: null });
  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal)
      .then((outlets) => setState({ status: 'ready', outlets, error: null }))
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setState({ status: 'error', outlets: [], error: toApiError(err).message });
      });
    return () => ctrl.abort();
  }, [load]);
  return state;
}

export interface MenuState {
  status: LoadStatus;
  items: MenuItem[];
  total: number;
  error: string | null;
  /** Refetch the current page without clearing it, e.g. after an edit. */
  reload: () => void;
}

/**
 * Loads one page of an outlet's menu. Previous items stay on screen while a new request is in
 * flight so filter changes do not flash an empty grid; stale responses are aborted.
 */
export function useMenu(outletId: string | null, filters: MenuFilters): MenuState {
  const { category, veg, q, page, limit } = filters;
  const [state, setState] = useState<Omit<MenuState, 'reload'>>({
    status: 'loading',
    items: [],
    total: 0,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!outletId) return;
    const ctrl = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: null }));
    listMenu(outletId, { category, veg, q, page, limit }, ctrl.signal)
      .then((result) =>
        setState({ status: 'ready', items: result.items, total: result.total, error: null }),
      )
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setState((s) => ({ ...s, status: 'error', error: toApiError(err).message }));
      });
    return () => ctrl.abort();
  }, [outletId, category, veg, q, page, limit, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
