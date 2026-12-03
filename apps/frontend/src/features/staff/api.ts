import { api } from '../../lib/api';
import type { Order } from '../orders/types';

export type KitchenTarget = 'ACCEPTED' | 'PREPARING' | 'READY';

export async function listKitchenOrders(outletId: string, signal?: AbortSignal): Promise<Order[]> {
  const res = await api.get<{ data: Order[] }>('/staff/orders', {
    params: { outletId },
    ...(signal ? { signal } : {}),
  });
  return res.data.data;
}

/** One kitchen step. The version is the one the staff member saw, so a stale click is refused. */
export async function setOrderStatus(
  id: string,
  status: KitchenTarget,
  expectedVersion: number,
): Promise<Order> {
  const res = await api.patch<{ data: { order: Order } }>(
    `/orders/${encodeURIComponent(id)}/status`,
    { status, expectedVersion },
  );
  return res.data.data.order;
}

export interface PickupPreview {
  order: Order;
  canPickUp: boolean;
  blocker: 'NOT_READY' | 'PAYMENT_DUE' | 'ALREADY_PICKED_UP' | 'NOT_COLLECTABLE' | null;
}

export async function verifyPickup(
  outletId: string,
  lookup: { token: number } | { code: string },
): Promise<PickupPreview> {
  const res = await api.post<{ data: PickupPreview }>('/staff/orders/verify-pickup', {
    outletId,
    ...lookup,
  });
  return res.data.data;
}

export async function recordCounterPayment(id: string, expectedVersion: number): Promise<Order> {
  const res = await api.post<{ data: { order: Order } }>(
    `/staff/orders/${encodeURIComponent(id)}/counter-payment`,
    { expectedVersion },
  );
  return res.data.data.order;
}

export async function markPickedUp(
  id: string,
  expectedVersion: number,
  identity: { token: number } | { code: string },
): Promise<Order> {
  const res = await api.post<{ data: { order: Order } }>(
    `/staff/orders/${encodeURIComponent(id)}/pickup`,
    { expectedVersion, ...identity },
  );
  return res.data.data.order;
}

export async function checkInOrder(id: string): Promise<Order> {
  const res = await api.post<{ data: { order: Order } }>(
    `/orders/${encodeURIComponent(id)}/check-in`,
  );
  return res.data.data.order;
}

export interface DisplayBoard {
  outletId: string;
  serviceDate: string;
  preparing: number[];
  ready: number[];
}

/** Public: no sign-in, token numbers only. */
export async function getDisplayBoard(
  outletId: string,
  signal?: AbortSignal,
): Promise<DisplayBoard> {
  const res = await api.get<{ data: DisplayBoard }>(
    `/display/outlets/${encodeURIComponent(outletId)}/tokens`,
    signal ? { signal } : {},
  );
  return res.data.data;
}
