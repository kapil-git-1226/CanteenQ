import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import type { LoadStatus } from '../catalog/hooks';
import { getOrder, listMyOrders } from './api';
import { isInFlight, type Order } from './types';

export interface OrderState {
  status: LoadStatus;
  order: Order | null;
  error: string | null;
  /** True when the order does not exist (or is not the viewer's). */
  notFound: boolean;
  setOrder: (o: Order) => void;
}

/**
 * Loads one order and keeps polling while its saga is still working (confirming, releasing or
 * cancelling). Polling stops by itself once the order settles, and on unmount.
 */
export function useOrder(orderId: string | null, intervalMs = 1_000): OrderState {
  const [state, setState] = useState<Omit<OrderState, 'setOrder'>>({
    status: 'loading',
    order: null,
    error: null,
    notFound: false,
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!orderId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();

    const tick = async () => {
      let again = true;
      try {
        const order = await getOrder(orderId, ctrl.signal);
        if (stopped) return;
        setState({ status: 'ready', order, error: null, notFound: false });
        again = isInFlight(order.status);
      } catch (err) {
        if (stopped || axios.isCancel(err)) return;
        const e = toApiError(err);
        if (e.status === 404) {
          setState({ status: 'ready', order: null, error: null, notFound: true });
          again = false;
        } else {
          // A failed poll is not a failed order: keep what we know and try again.
          setState((s) => ({ ...s, status: s.order ? 'ready' : 'error', error: e.message }));
        }
      }
      if (again && !stopped) timer = setTimeout(() => void tick(), intervalMs);
    };
    void tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [orderId, intervalMs, nonce]);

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

export function useMyOrders(page: number, limit = 10): MyOrdersState {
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
    listMyOrders(page, limit, ctrl.signal)
      .then((r) => setState({ status: 'ready', orders: r.orders, total: r.total, error: null }))
      .catch((err: unknown) => {
        if (axios.isCancel(err)) return;
        setState((s) => ({ ...s, status: 'error', error: toApiError(err).message }));
      });
    return () => ctrl.abort();
  }, [page, limit, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
