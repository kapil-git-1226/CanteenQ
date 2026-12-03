/** What a payment provider's order looks like to us. Amounts are integer paise. */
export interface ProviderPayment {
  id: string;
  orderId: string | null;
  status: 'created' | 'authorized' | 'captured' | 'failed' | 'refunded';
  amountPaise: number;
  currency: string;
  failureDescription: string | null;
}

export interface ProviderRefund {
  id: string;
  status: 'pending' | 'processed' | 'failed';
}

/**
 * The provider said no, definitively (a 4xx): retrying the same request will not help. Anything
 * else that goes wrong is `ProviderUnavailableError`: the call may or may not have taken effect.
 */
export class ProviderRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderRejectedError';
  }
}

export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderUnavailableError';
  }
}

/**
 * The seam between payment logic and a payment provider. Razorpay test mode implements it for
 * real use; the mock implements it offline for CI and demos (planning.md section 11, Phase 7).
 */
export interface PaymentProvider {
  readonly name: 'razorpay' | 'mock';
  /** Public key the browser checkout needs. Never a secret. */
  readonly publicKeyId: string | null;
  createOrder(input: {
    receipt: string;
    amountPaise: number;
    currency: 'INR';
    notes: Record<string, string>;
  }): Promise<{ providerOrderId: string }>;
  /** Used to settle an ambiguous create: did the provider make an order for this receipt? */
  findOrderByReceipt(receipt: string): Promise<{ providerOrderId: string } | null>;
  listOrderPayments(providerOrderId: string): Promise<ProviderPayment[]>;
  capturePayment(paymentId: string, amountPaise: number, currency: 'INR'): Promise<void>;
  createRefund(input: {
    paymentId: string;
    amountPaise: number;
    idempotencyKey: string;
    receipt: string;
  }): Promise<ProviderRefund>;
  /** Used to settle an ambiguous refund: did the provider already make one for this receipt? */
  findRefund(paymentId: string, receipt: string): Promise<ProviderRefund | null>;
}
