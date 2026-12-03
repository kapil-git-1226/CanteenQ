import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentPanel } from '../src/features/payments/PaymentPanel';
import { paymentSummary, refundMessage, type Payment } from '../src/features/payments/types';
import { api } from '../src/lib/api';
import { envelopeError, makeAdapter, signedInAs, type Handler } from './helpers';

const originalAdapter = api.defaults.adapter;
const ORDER_ID = 'b'.repeat(24);
const payment = (over: Partial<Payment> = {}): Payment => ({
  orderId: ORDER_ID,
  attemptNo: 1,
  state: 'CREATED',
  provider: 'razorpay',
  keyId: 'rzp_test_abc',
  providerOrderId: 'order_X',
  amountPaise: 10000,
  currency: 'INR',
  failureReason: null,
  canRetry: false,
  refundState: 'NONE',
  ...over,
});

function mount(handler: Handler) {
  const adapter = makeAdapter(handler);
  api.defaults.adapter = adapter;
  signedInAs('student');
  render(<PaymentPanel orderId={ORDER_ID} />);
  return adapter;
}
const ok = (p: Payment) => ({ status: 200, data: { success: true, data: p } });

beforeEach(() => {
  delete (window as { Razorpay?: unknown }).Razorpay;
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
  vi.restoreAllMocks();
});

describe('PaymentPanel', () => {
  it('shows a preparing state until the payment exists, without calling it an error', async () => {
    mount(() => envelopeError(404, 'NOT_FOUND', 'Payment not found'));
    expect(await screen.findByText(/preparing your payment/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers to pay the amount from the server, and opens the provider window with its order', async () => {
    const opened: unknown[] = [];
    class FakeRazorpay {
      constructor(public options: unknown) {
        opened.push(options);
      }
      on() {}
      open() {}
    }
    (window as { Razorpay?: unknown }).Razorpay = FakeRazorpay;
    mount(() => ok(payment()));
    const button = await screen.findByRole('button', { name: /pay ₹100/i });
    fireEvent.click(button);
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]).toMatchObject({
      key: 'rzp_test_abc',
      order_id: 'order_X',
      amount: 10000,
      currency: 'INR',
    });
  });

  it('treats the widget finishing as a reason to ask the server, not as proof of payment', async () => {
    let finish: (() => void) | undefined;
    class FakeRazorpay {
      constructor(options: { handler: () => void }) {
        finish = options.handler;
      }
      on() {}
      open() {}
    }
    (window as { Razorpay?: unknown }).Razorpay = FakeRazorpay;
    const adapter = mount(() => ok(payment()));
    fireEvent.click(await screen.findByRole('button', { name: /pay ₹100/i }));
    await waitFor(() => expect(finish).toBeDefined());
    const before = adapter.calls.length;
    finish!();
    expect(await screen.findByText(/checking your payment/i)).toBeInTheDocument();
    await waitFor(() => expect(adapter.calls.length).toBeGreaterThan(before));
    expect(screen.queryByText(/payment received/i)).not.toBeInTheDocument();
  });

  it('says the payment was received once the server reports it captured', async () => {
    mount(() => ok(payment({ state: 'CAPTURED' })));
    expect(await screen.findByText(/payment received/i)).toBeInTheDocument();
  });

  it('tells a customer whose payment is in doubt not to pay again', async () => {
    mount(() => ok(payment({ state: 'UNKNOWN' })));
    expect(await screen.findByText(/do not pay again/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pay/i })).not.toBeInTheDocument();
  });

  it('offers a retry after a failure, and asks the server for a new attempt', async () => {
    const adapter = mount((c) =>
      c.method === 'post'
        ? { status: 202, data: { success: true, data: {} } }
        : ok(payment({ state: 'FAILED', canRetry: true })),
    );
    fireEvent.click(await screen.findByRole('button', { name: /try payment again/i }));
    await waitFor(() =>
      expect(adapter.calls.some((c) => c.method === 'post' && c.url?.endsWith('/retry'))).toBe(
        true,
      ),
    );
  });

  it('shows the refusal when a retry is not allowed', async () => {
    mount((c) =>
      c.method === 'post'
        ? envelopeError(409, 'CONFLICT', 'This order is no longer waiting for payment')
        : ok(payment({ state: 'FAILED', canRetry: true })),
    );
    fireEvent.click(await screen.findByRole('button', { name: /try payment again/i }));
    expect(await screen.findByText(/no longer waiting for payment/i)).toBeInTheDocument();
  });

  it('does not offer a retry when the server says it is not possible', async () => {
    mount(() => ok(payment({ state: 'FAILED', canRetry: false })));
    expect(await screen.findByText(/did not go through/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try payment again/i })).not.toBeInTheDocument();
  });

  it('explains the offline demo provider instead of showing a pay button', async () => {
    mount(() => ok(payment({ provider: 'mock', keyId: null })));
    expect(await screen.findByText(/offline demo payment provider/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^pay/i })).not.toBeInTheDocument();
  });
});

describe('payment wording', () => {
  it('describes where the money stands in plain words', () => {
    expect(paymentSummary('ONLINE', 'CAPTURED')).toBe('Paid online');
    expect(paymentSummary('ONLINE', 'REFUND_PENDING')).toMatch(/refund/i);
    expect(paymentSummary('ONLINE', 'REFUNDED')).toBe('Refunded');
    expect(paymentSummary('PAY_AT_COUNTER', 'PAY_AT_COUNTER')).toMatch(/at the counter/i);
    expect(paymentSummary('PAY_AT_COUNTER', 'PAID_AT_COUNTER')).toBe('Paid at the counter');
  });

  it('never promises "not charged" once a payment was captured', () => {
    expect(refundMessage('CAPTURED')).toBeNull();
    expect(refundMessage('REFUND_PENDING')).toMatch(/refunded/i);
    expect(refundMessage('REFUND_FAILED')).toMatch(/contact/i);
    expect(refundMessage('PENDING')).toMatch(/not been charged/i);
  });
});
