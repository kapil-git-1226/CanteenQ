/** Client-side mirror of `PaymentDto` in `@canteenq/contracts`. The server stays the authority. */
export type PaymentAttemptState = 'CREATING' | 'CREATED' | 'CAPTURED' | 'FAILED' | 'UNKNOWN';

export interface Payment {
  orderId: string;
  attemptNo: number;
  state: PaymentAttemptState;
  provider: 'razorpay' | 'mock';
  /** Public key id for the provider's checkout widget (never a secret). */
  keyId: string | null;
  providerOrderId: string | null;
  amountPaise: number;
  currency: 'INR';
  failureReason: string | null;
  canRetry: boolean;
  refundState: 'NONE' | 'PENDING' | 'REFUNDED' | 'FAILED' | 'NEEDS_REVIEW';
}

/** Plain-language payment line for an order, from the order's own `paymentStatus`. */
export function paymentSummary(method: 'PAY_AT_COUNTER' | 'ONLINE', status: string): string {
  if (method === 'PAY_AT_COUNTER') {
    return status === 'PAID_AT_COUNTER'
      ? 'Paid at the counter'
      : 'Pay at the counter when you collect';
  }
  switch (status) {
    case 'CAPTURED':
      return 'Paid online';
    case 'REFUND_PENDING':
      return 'Refund on its way';
    case 'REFUNDED':
      return 'Refunded';
    case 'REFUND_FAILED':
      return 'Refund needs attention. Please contact the canteen';
    case 'FAILED':
      return 'Payment failed';
    case 'UNKNOWN':
      return 'Confirming your payment';
    default:
      return 'Waiting for payment';
  }
}

/** What to tell the customer about money on an order that did not go ahead. */
export function refundMessage(paymentStatus: string): string | null {
  switch (paymentStatus) {
    case 'REFUND_PENDING':
      return 'Your payment is being refunded to the original method.';
    case 'REFUNDED':
      return 'Your payment has been refunded.';
    case 'REFUND_FAILED':
      return 'We could not complete your refund automatically. Please contact the canteen.';
    case 'PENDING':
    case 'FAILED':
    case 'UNKNOWN':
      return 'You have not been charged.';
    default:
      return null;
  }
}
