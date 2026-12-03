import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { toApiError } from '../../lib/api';
import { getPayment } from './api';
import type { Payment } from './types';

export interface PaymentState {
  payment: Payment | null;
  error: string | null;
  /** Read again now, for example right after the customer closes the payment window. */
  refresh: () => void;
}

/**
 * Follows the payment attempt of an order while it is waiting to be paid. The payment record can
 * appear a moment after the order (the saga creates it), so "not found yet" is not an error.
 */
export function usePayment(orderId: string, active: boolean, intervalMs = 2_000): PaymentState {
  const [payment, setPayment] = useState<Payment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    const tick = async () => {
      try {
        const p = await getPayment(orderId, ctrl.signal);
        if (stopped) return;
        setPayment(p);
        setError(null);
      } catch (err) {
        if (stopped || axios.isCancel(err)) return;
        setError(toApiError(err).message);
      }
      if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
    };
    void tick();
    return () => {
      stopped = true;
      ctrl.abort();
      if (timer) clearTimeout(timer);
    };
  }, [orderId, active, intervalMs, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { payment, error, refresh };
}
