import { HEADER_REQUEST_ID, SERVICE_SCOPES } from '@canteenq/contracts';
import { outgoingTraceHeaders, signServiceToken, type PrivateKey } from '@canteenq/http-common';

/** The order's state as far as a payment retry is concerned. */
export interface OrderCheckoutState {
  orderId: string;
  userId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  totalPaise: number | null;
  /** True while the checkout saga is waiting for this order to be paid. */
  awaitingPayment: boolean;
  deadline: string | null;
}

export interface OrderCheckoutSource {
  /** Null when the order does not exist. Throws when the lookup cannot be completed. */
  get(orderId: string): Promise<OrderCheckoutState | null>;
}

export interface OrderCheckoutClientOptions {
  orderUrl: string;
  privateKey: PrivateKey;
  issuer: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Bounded read of an order's authoritative checkout state with a short-lived service token. */
export class OrderCheckoutClient implements OrderCheckoutSource {
  constructor(private readonly o: OrderCheckoutClientOptions) {}

  async get(orderId: string): Promise<OrderCheckoutState | null> {
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      'order-service',
      SERVICE_SCOPES.orderCheckout,
    );
    const res = await (this.o.fetchImpl ?? fetch)(
      new URL(`/internal/orders/${encodeURIComponent(orderId)}/checkout`, this.o.orderUrl),
      {
        headers: {
          'x-service-token': token,
          [HEADER_REQUEST_ID]: crypto.randomUUID(),
          ...outgoingTraceHeaders(),
        },
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 2_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`order checkout lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: OrderCheckoutState };
    if (!body.data) throw new Error('order checkout lookup returned no data');
    return body.data;
  }
}
