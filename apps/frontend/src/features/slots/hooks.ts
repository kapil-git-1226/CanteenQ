import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import type { LoadStatus } from '../catalog/hooks';
import { getSlotConfig, listSlots } from './api';
import type { Slot, SlotConfig } from './types';

export interface SlotConfigState {
  status: LoadStatus;
  config: SlotConfig | null;
  /** True when the outlet has no schedule yet (404), which is a normal first-time state. */
  notConfigured: boolean;
  error: string | null;
  reload: () => void;
}

export function useSlotConfig(outletId: string | null): SlotConfigState {
  const [state, setState] = useState<Omit<SlotConfigState, 'reload'>>({
    status: 'loading',
    config: null,
    notConfigured: false,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!outletId) return;
    const ctrl = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: null }));
    getSlotConfig(outletId, ctrl.signal)
      .then((config) => setState({ status: 'ready', config, notConfigured: false, error: null }))
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        const e = toApiError(err);
        if (e.status === 404) {
          setState({ status: 'ready', config: null, notConfigured: true, error: null });
        } else {
          setState({ status: 'error', config: null, notConfigured: false, error: e.message });
        }
      });
    return () => ctrl.abort();
  }, [outletId, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

export interface SlotsState {
  status: LoadStatus;
  slots: Slot[];
  /** The date parameter used to fetch the displayed response. */
  requestedDate: string | undefined;
  /** The service date the server resolved (today in the outlet's timezone when none was asked). */
  serviceDate: string | null;
  error: string | null;
  /** Refetch without clearing the list; resolves with the fresh slots. */
  reload: () => Promise<Slot[]>;
}

/**
 * Loads the pickup windows of one outlet and date. Previous slots stay on screen while a new
 * request is in flight. `refreshMs` re-polls so crowd levels stay roughly current.
 */
export function useSlots(
  outletId: string | null,
  date: string | undefined,
  refreshMs = 0,
): SlotsState {
  const [state, setState] = useState<Omit<SlotsState, 'reload'>>({
    status: 'loading',
    slots: [],
    requestedDate: undefined,
    serviceDate: null,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!outletId) return;
    const ctrl = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: null }));
    listSlots(outletId, date, ctrl.signal)
      .then((r) => {
        setState({
          status: 'ready',
          slots: r.slots,
          requestedDate: date,
          serviceDate: r.serviceDate,
          error: null,
        });
      })
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setState((s) => ({ ...s, status: 'error', error: toApiError(err).message }));
      });
    return () => ctrl.abort();
  }, [outletId, date, nonce]);

  useEffect(() => {
    if (!outletId || refreshMs <= 0) return;
    const t = setInterval(() => setNonce((n) => n + 1), refreshMs);
    return () => clearInterval(t);
  }, [outletId, refreshMs]);

  const reload = useCallback(async (): Promise<Slot[]> => {
    if (!outletId) return [];
    const r = await listSlots(outletId, date);
    setState({
      status: 'ready',
      slots: r.slots,
      requestedDate: date,
      serviceDate: r.serviceDate,
      error: null,
    });
    return r.slots;
  }, [outletId, date]);

  return { ...state, reload };
}
