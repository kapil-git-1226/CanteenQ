import axios from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toApiError } from '../../lib/api';
import type { Order } from '../orders/types';
import { useRealtime } from '../realtime/RealtimeProvider';
import { listKitchenOrders } from './api';

export interface KitchenBoardState {
  status: 'loading' | 'ready' | 'error';
  orders: Order[];
  error: string | null;
  reload: () => void;
  /** Token numbers of orders that arrived since the board was opened (for the alert). */
  newest: { orderId: string; at: number } | null;
}

const FALLBACK_POLL_MS = 5_000;

/**
 * The kitchen's live list for one outlet. The socket says "something changed"; the list is always
 * re-read over HTTP, so a missed message costs at most one refetch. After a reconnect it refetches
 * once, and without a live connection it polls every few seconds, so the board is right either way.
 */
export function useKitchenBoard(outletId: string | null): KitchenBoardState {
  const [state, setState] = useState<Omit<KitchenBoardState, 'reload'>>({
    status: 'loading',
    orders: [],
    error: null,
    newest: null,
  });
  const [nonce, setNonce] = useState(0);
  const realtime = useRealtime();
  const connected = useRef(false);
  connected.current = realtime?.status === 'connected';
  const known = useRef(new Set<string>());
  const on = realtime?.on;
  const join = realtime?.join;
  const onReconnect = realtime?.onReconnect;

  useEffect(() => {
    if (!outletId || !on || !join || !onReconnect) return;
    const leave = join('outlet:join', { outletId });
    const refetch = () => setNonce((n) => n + 1);
    const offStatus = on('order:status', refetch);
    const offCreated = on('order:created', refetch);
    const offReconnect = onReconnect(refetch);
    return () => {
      leave();
      offStatus();
      offCreated();
      offReconnect();
    };
  }, [outletId, on, join, onReconnect]);

  // When the connection drops, restart the loop so the slow polling takes over.
  const liveStatus = realtime?.status;
  useEffect(() => {
    if (liveStatus && liveStatus !== 'connected') setNonce((n) => n + 1);
  }, [liveStatus]);

  useEffect(() => {
    if (!outletId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    const tick = async () => {
      try {
        const orders = await listKitchenOrders(outletId, ctrl.signal);
        if (stopped) return;
        const fresh = orders.find((o) => !known.current.has(o.id) && known.current.size > 0);
        for (const o of orders) known.current.add(o.id);
        if (known.current.size === 0) known.current.add('');
        setState((s) => ({
          status: 'ready',
          orders,
          error: null,
          newest: fresh ? { orderId: fresh.id, at: Date.now() } : s.newest,
        }));
      } catch (err) {
        if (stopped || axios.isCancel(err)) return;
        setState((s) => ({
          ...s,
          status: s.orders.length ? 'ready' : 'error',
          error: toApiError(err).message,
        }));
      }
      if (!stopped && !connected.current) timer = setTimeout(() => void tick(), FALLBACK_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [outletId, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
