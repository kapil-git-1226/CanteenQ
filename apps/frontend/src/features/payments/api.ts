import { api } from '../../lib/api';
import type { Payment } from './types';

/** Null while the payment service has not created the attempt yet (the saga is still on its way). */
export async function getPayment(orderId: string, signal?: AbortSignal): Promise<Payment | null> {
  try {
    const res = await api.get<{ data: Payment }>(
      `/payments/orders/${encodeURIComponent(orderId)}`,
      signal ? { signal } : {},
    );
    return res.data.data;
  } catch (err) {
    if ((err as { response?: { status?: number } }).response?.status === 404) return null;
    throw err;
  }
}

export async function retryPayment(orderId: string): Promise<void> {
  await api.post(`/payments/orders/${encodeURIComponent(orderId)}/retry`);
}
