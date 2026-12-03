import {
  ProviderRejectedError,
  ProviderUnavailableError,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
} from './types.js';

export interface RazorpayOptions {
  keyId: string;
  keySecret: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface RzpPayment {
  id: string;
  order_id?: string | null;
  status: string;
  amount: number;
  currency: string;
  error_description?: string | null;
}

interface RzpRefund {
  id: string;
  status: string;
  receipt?: string | null;
}

/** Map Razorpay's refund status to ours; anything unexpected stays "pending" until looked at again. */
const refundStatus = (s: string): ProviderRefund['status'] =>
  s === 'processed' ? 'processed' : s === 'failed' ? 'failed' : 'pending';

/**
 * Razorpay (test mode) over plain HTTPS, no SDK. Only calls documented at razorpay.com/docs/api:
 * create order, fetch orders by receipt, fetch an order's payments, capture, refund with the
 * `X-Refund-Idempotency` header, and fetch a payment's refunds. Key id and secret travel only in
 * the Basic auth header and are never logged.
 */
export class RazorpayProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;
  readonly publicKeyId: string;
  private readonly auth: string;
  private readonly base: string;

  constructor(private readonly o: RazorpayOptions) {
    this.publicKeyId = o.keyId;
    this.auth = `Basic ${Buffer.from(`${o.keyId}:${o.keySecret}`).toString('base64')}`;
    this.base = (o.baseUrl ?? 'https://api.razorpay.com/v1').replace(/\/$/, '');
  }

  /**
   * One HTTP call. A 4xx is a definitive refusal. A timeout, network error, 5xx, 429 or 409 is
   * "no answer": the caller must not assume the request had no effect.
   */
  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(`${this.base}${path}`, {
        method,
        headers: {
          authorization: this.auth,
          'content-type': 'application/json',
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 8_000),
      });
    } catch (err) {
      throw new ProviderUnavailableError(`razorpay ${method} ${path} failed: ${String(err)}`);
    }
    if (res.ok) return (await res.json()) as T;
    const detail = (await res.json().catch(() => null)) as {
      error?: { code?: string; description?: string };
    } | null;
    const code = detail?.error?.code ?? `HTTP_${res.status}`;
    const message = detail?.error?.description ?? `HTTP ${res.status}`;
    if (res.status >= 500 || res.status === 429 || res.status === 409) {
      throw new ProviderUnavailableError(`razorpay ${method} ${path}: ${code}`);
    }
    throw new ProviderRejectedError(code, message);
  }

  async createOrder(input: {
    receipt: string;
    amountPaise: number;
    currency: 'INR';
    notes: Record<string, string>;
  }): Promise<{ providerOrderId: string }> {
    const r = await this.call<{ id: string }>('POST', '/orders', {
      amount: input.amountPaise,
      currency: input.currency,
      receipt: input.receipt,
      notes: input.notes,
    });
    return { providerOrderId: r.id };
  }

  async findOrderByReceipt(receipt: string): Promise<{ providerOrderId: string } | null> {
    const r = await this.call<{ items: Array<{ id: string }> }>(
      'GET',
      `/orders?receipt=${encodeURIComponent(receipt)}&count=2`,
    );
    return r.items[0] ? { providerOrderId: r.items[0].id } : null;
  }

  async listOrderPayments(providerOrderId: string): Promise<ProviderPayment[]> {
    const r = await this.call<{ items: RzpPayment[] }>(
      'GET',
      `/orders/${encodeURIComponent(providerOrderId)}/payments`,
    );
    return r.items.map((p) => ({
      id: p.id,
      orderId: p.order_id ?? null,
      status: (['created', 'authorized', 'captured', 'failed', 'refunded'].includes(p.status)
        ? p.status
        : 'created') as ProviderPayment['status'],
      amountPaise: p.amount,
      currency: p.currency,
      failureDescription: p.error_description ?? null,
    }));
  }

  async capturePayment(paymentId: string, amountPaise: number, currency: 'INR'): Promise<void> {
    await this.call('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, {
      amount: amountPaise,
      currency,
    });
  }

  async createRefund(input: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
    receipt: string;
  }): Promise<ProviderRefund> {
    const r = await this.call<RzpRefund>(
      'POST',
      `/payments/${encodeURIComponent(input.paymentId)}/refund`,
      { amount: input.amountPaise, speed: 'normal', receipt: input.receipt },
      { 'X-Refund-Idempotency': input.idempotencyKey },
    );
    return { id: r.id, status: refundStatus(r.status) };
  }

  async findRefund(paymentId: string, receipt: string): Promise<ProviderRefund | null> {
    const r = await this.call<{ items: RzpRefund[] }>(
      'GET',
      `/payments/${encodeURIComponent(paymentId)}/refunds?count=100`,
    );
    const hit = r.items.find((x) => x.receipt === receipt);
    return hit ? { id: hit.id, status: refundStatus(hit.status) } : null;
  }
}
