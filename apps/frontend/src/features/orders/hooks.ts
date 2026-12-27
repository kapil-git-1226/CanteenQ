import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import type { LoadStatus } from '../catalog/hooks';
import { useRealtime } from '../realtime/RealtimeProvider';
import { getOrder, listMyOrders } from './api';
import { isInFlight, isKitchenLive, type Order } from './types';

export interface OrderState {
  status: LoadStatus;
  order: Order | null;
  error: string | null;
  /** True when the order does not exist (or is not the viewer's). */
  notFound: boolean;
  setOrder: (o: Order) => void;
}

/** Without a live connection an order on its way to pickup is re-read this often. */
const FALLBACK_POLL_MS = 5_000;

/**
 * Loads one order and keeps it fresh. While the saga works (confirming, releasing, cancelling) it
 * polls. For the kitchen stages it listens for `order:status` over the socket and refetches, and
 * refetches again after every reconnect. If the socket is not connected it polls slowly instead,
 * so the page is correct either way. Everything stops on unmount.
 */
export function useOrder(orderId: string | null, intervalMs = 1_000): OrderState {
  const [state, setState] = useState<Omit<OrderState, 'setOrder'>>({
    status: 'loading',
    order: null,
    error: null,
    notFound: false,
  });
  const [nonce, setNonce] = useState(0);
  const realtime = useRealtime();
  const connected = realtime?.status === 'connected';
  const on = realtime?.on;
  const join = realtime?.join;
  const onReconnect = realtime?.onReconnect;

  useEffect(() => {
    if (!orderId || !on || !join || !onReconnect) return;
    const leave = join('order:join', { orderId });
    const off = on('order:status', (p) => {
      if ((p as { orderId?: string } | null)?.orderId === orderId) setNonce((n) => n + 1);
    });
    const offReconnect = onReconnect(() => setNonce((n) => n + 1));
    return () => {
      leave();
      off();
      offReconnect();
    };
  }, [orderId, on, join, onReconnect]);

  useEffect(() => {
    if (!orderId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();

    const tick = async () => {
      let next: number | null = null;
      try {
        const order = await getOrder(orderId, ctrl.signal);
        if (stopped) return;
        setState({ status: 'ready', order, error: null, notFound: false });
        if (isInFlight(order.status)) next = intervalMs;
        else if (isKitchenLive(order.status) && !connected) next = FALLBACK_POLL_MS;
      } catch (err) {
        if (stopped || axios.isCancel(err)) return;
        const e = toApiError(err);
        if (e.status === 404) {
          setState({ status: 'ready', order: null, error: null, notFound: true });
        } else {
          // A failed poll is not a failed order: keep what we know and try again.
          setState((s) => ({ ...s, status: s.order ? 'ready' : 'error', error: e.message }));
          next = intervalMs;
        }
      }
      if (next !== null && !stopped) timer = setTimeout(() => void tick(), next);
    };
    void tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [orderId, intervalMs, nonce, connected]);

  /** Show a fresher copy (for example the cancel response) and resume polling if it is in flight. */
  const setOrder = useCallback((order: Order) => {
    setState({ status: 'ready', order, error: null, notFound: false });
    if (isInFlight(order.status)) setNonce((n) => n + 1);
  }, []);
  return { ...state, setOrder };
}

export interface MyOrdersState {
  status: LoadStatus;
  orders: Order[];
  total: number;
  error: string | null;
  reload: () => void;
}

export function useMyOrders(page: number, limit = 10, orderStatus?: 'PICKED_UP'): MyOrdersState {
  const [state, setState] = useState<Omit<MyOrdersState, 'reload'>>({
    status: 'loading',
    orders: [],
    total: 0,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ ...s, status: 'loading', error: null }));
    listMyOrders(page, limit, ctrl.signal, orderStatus)
      .then((r) => setState({ status: 'ready', orders: r.orders, total: r.total, error: null }))
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setState((s) => ({ ...s, status: 'error', error: toApiError(err).message }));
      });
    return () => ctrl.abort();
  }, [page, limit, nonce, orderStatus]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
