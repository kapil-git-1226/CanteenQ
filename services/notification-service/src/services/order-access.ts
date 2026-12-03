import { HEADER_REQUEST_ID, SERVICE_SCOPES } from '@canteenq/contracts';
import { signServiceToken, type PrivateKey } from '@canteenq/http-common';
import type { OrderAccess } from '../domain/rooms.js';

/** Where order ownership comes from. The order service owns it; tests substitute a fake. */
export interface OrderAccessSource {
  /** Null when the order does not exist. Throws when the lookup cannot be completed. */
  get(orderId: string): Promise<OrderAccess | null>;
}

export interface OrderAccessClientOptions {
  orderUrl: string;
  privateKey: PrivateKey;
  issuer: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Bounded read of one order's owner and outlet with a short-lived service token. */
export class OrderAccessClient implements OrderAccessSource {
  constructor(private readonly o: OrderAccessClientOptions) {}

  async get(orderId: string): Promise<OrderAccess | null> {
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      'order-service',
      SERVICE_SCOPES.orderAccess,
    );
    const res = await (this.o.fetchImpl ?? fetch)(
      new URL(`/internal/orders/${encodeURIComponent(orderId)}/access`, this.o.orderUrl),
      {
        headers: { 'x-service-token': token, [HEADER_REQUEST_ID]: crypto.randomUUID() },
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 2_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`order access lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: OrderAccess };
    if (!body.data) throw new Error('order access lookup returned no data');
    return body.data;
  }
}
