/**
 * Client-side mirror of the order DTOs in `@canteenq/contracts` (the frontend does not import
 * workspace packages). The server stays the authority; these only describe what it returns.
 */
export type OrderStatus =
  | 'PENDING_CHECKOUT'
  | 'COMPENSATING'
  | 'FAILED'
  | 'PLACED'
  | 'CANCEL_PENDING'
  | 'CANCELLED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'PICKED_UP'
  | 'NO_SHOW';

export interface OrderItem {
  menuItemId: string;
  name: string | null;
  pricePaise: number | null;
  qty: number;
}

export interface Order {
  id: string;
  status: OrderStatus;
  outletId: string;
  slotId: string;
  serviceDate: string;
  slotStartsAt: string;
  slotEndsAt: string;
  items: OrderItem[];
  totalPaise: number | null;
  tokenNumber: number | null;
  paymentMethod: 'PAY_AT_COUNTER' | 'ONLINE';
  paymentStatus: string;
  failureReason: string | null;
  pickupCode: string | null;
  history: { status: OrderStatus; at: string; note: string | null }[];
  canCancel: boolean;
  paymentRecorded: boolean;
  checkInAt: string | null;
  readyAt: string | null;
  pickedUpAt: string | null;
  version: number;
  createdAt: string;
}

export interface CheckoutAccepted {
  orderId: string;
  status: OrderStatus;
  statusUrl: string;
}

/** Statuses where the saga is still working and the client should keep polling. */
const IN_FLIGHT: ReadonlySet<OrderStatus> = new Set([
  'PENDING_CHECKOUT',
  'COMPENSATING',
  'CANCEL_PENDING',
]);

export const isInFlight = (s: OrderStatus): boolean => IN_FLIGHT.has(s);

/** Placed and moving through the kitchen: updates arrive over the socket, or by slow polling. */
const KITCHEN_LIVE: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
]);
export const isKitchenLive = (s: OrderStatus): boolean => KITCHEN_LIVE.has(s);

export const STATUS_LABEL: Record<OrderStatus, string> = {
  PENDING_CHECKOUT: 'Confirming',
  COMPENSATING: 'Releasing',
  FAILED: 'Not placed',
  PLACED: 'Placed',
  CANCEL_PENDING: 'Cancelling',
  CANCELLED: 'Cancelled',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  PICKED_UP: 'Picked up',
  NO_SHOW: 'Missed',
};

/** Plain-language reasons for a failed checkout; the machine code is never shown. */
export const FAILURE_MESSAGE: Record<string, string> = {
  SLOT_FULL: 'That pickup window filled up. Please choose another one.',
  SLOT_CLOSED: 'That pickup window is closed. Please choose another one.',
  SLOT_CUTOFF_PASSED: 'That pickup window is too close to start. Please choose a later one.',
  SLOT_NOT_FOUND: 'That pickup window no longer exists. Please choose another one.',
  OUTLET_NOT_FOUND: 'This canteen is not available right now.',
  OUTLET_INACTIVE: 'This canteen is closed for orders right now.',
  ITEM_NOT_FOUND: 'An item in your cart is no longer on the menu.',
  ITEM_UNAVAILABLE: 'An item in your cart is unavailable right now.',
  INSUFFICIENT_STOCK: 'Some items ran out of stock. Please adjust your cart.',
  RESERVATION_EXPIRED: 'Your reservation expired before the order was confirmed.',
  CHECKOUT_TIMEOUT: 'This took too long, so nothing was reserved. Please try again.',
  UNKNOWN: 'Something went wrong and nothing was reserved. Please try again.',
};

export const failureMessage = (code: string | null): string =>
  FAILURE_MESSAGE[code ?? 'UNKNOWN'] ?? FAILURE_MESSAGE['UNKNOWN']!;
