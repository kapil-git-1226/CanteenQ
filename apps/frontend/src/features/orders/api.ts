import { api } from '../../lib/api';
import type { CheckoutAccepted, Order } from './types';

export interface CheckoutBody {
  outletId: string;
  slotId: string;
  items: { menuItemId: string; qty: number }[];
  paymentMethod: 'PAY_AT_COUNTER' | 'ONLINE';
}

export async function recommendPickup(
  outletId: string,
  serviceDate: string,
  items: CheckoutBody['items'],
  signal: AbortSignal,
): Promise<string | null> {
  const res = await api.post<{ data: { recommendedSlotId: string | null } }>(
    '/orders/pickup-recommendation',
    { outletId, serviceDate, items },
    { signal, timeout: 3_000 },
  );
  return res.data.data.recommendedSlotId;
}

/** The key identifies one checkout attempt: retries of the same attempt must send the same key. */
export async function createOrder(
  body: CheckoutBody,
  idempotencyKey: string,
): Promise<CheckoutAccepted> {
  const res = await api.post<{ data: CheckoutAccepted }>('/orders', body, {
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  return res.data.data;
}

export async function getOrder(id: string, signal?: AbortSignal): Promise<Order> {
  const res = await api.get<{ data: { order: Order } }>(
    `/orders/${encodeURIComponent(id)}`,
    signal ? { signal } : {},
  );
  return res.data.data.order;
}

export async function listMyOrders(
  page: number,
  limit: number,
  signal?: AbortSignal,
  status?: 'PICKED_UP',
): Promise<{ orders: Order[]; total: number }> {
  const res = await api.get<{ data: Order[]; meta: { total: number } }>('/orders/mine', {
    params: { page, limit, status },
    ...(signal ? { signal } : {}),
  });
  return { orders: res.data.data, total: res.data.meta.total };
}

export async function cancelOrder(id: string): Promise<Order> {
  const res = await api.post<{ data: { order: Order } }>(
    `/orders/${encodeURIComponent(id)}/cancel`,
  );
  return res.data.data.order;
}
