/**
 * Razorpay's hosted checkout widget (https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/).
 * The browser only collects the payment. Whether it succeeded is decided by the server, from the
 * provider, so the widget's success callback is never treated as proof.
 */
const SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  handler: () => void;
  modal: { ondismiss: () => void };
  theme: { color: string };
}

interface RazorpayInstance {
  open: () => void;
  on: (event: 'payment.failed', cb: () => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

let loading: Promise<void> | null = null;

export function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      reject(new Error('Could not load the payment window. Check your connection.'));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export interface CheckoutRequest {
  keyId: string;
  providerOrderId: string;
  amountPaise: number;
  description: string;
  /** The customer finished or closed the window; the server confirms the result either way. */
  onDone: () => void;
}

export async function openRazorpay(r: CheckoutRequest): Promise<void> {
  await loadRazorpay();
  if (!window.Razorpay) throw new Error('The payment window is not available.');
  const widget = new window.Razorpay({
    key: r.keyId,
    amount: r.amountPaise,
    currency: 'INR',
    order_id: r.providerOrderId,
    name: 'CanteenQ',
    description: r.description,
    handler: r.onDone,
    modal: { ondismiss: r.onDone },
    theme: { color: '#7A1F2B' },
  });
  widget.on('payment.failed', r.onDone);
  widget.open();
}
