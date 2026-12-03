import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { toApiError } from '../../lib/api';
import { formatPrice } from '../catalog/types';
import { retryPayment } from './api';
import { usePayment } from './hooks';
import { openRazorpay } from './razorpay';

/**
 * Shown while an online order waits for its payment. Everything here is a view of what the payment
 * service reports; the buttons only start a payment or ask for a new attempt.
 */
export function PaymentPanel({ orderId }: { orderId: string }) {
  const { payment, error, refresh } = usePayment(orderId, true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!payment) {
    return (
      <div aria-live="polite" className="card flex items-center gap-4 p-6">
        <Spinner label="Working" />
        <div>
          <p className="font-semibold">Preparing your payment…</p>
          <p className="text-sm text-ink-soft">Your pickup window and food are being held.</p>
          {error && <p className="mt-1 text-sm text-terracotta">{error} Still trying…</p>}
        </div>
      </div>
    );
  }

  async function pay() {
    if (!payment?.keyId || !payment.providerOrderId) return;
    setNotice(null);
    setBusy(true);
    try {
      await openRazorpay({
        keyId: payment.keyId,
        providerOrderId: payment.providerOrderId,
        amountPaise: payment.amountPaise,
        description: 'CanteenQ order',
        onDone: () => {
          setNotice('Checking your payment…');
          refresh();
        },
      });
    } catch (err) {
      setNotice(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  async function again() {
    setNotice(null);
    setBusy(true);
    try {
      await retryPayment(orderId);
      refresh();
    } catch (err) {
      setNotice(toApiError(err).message);
    } finally {
      setBusy(false);
    }
  }

  const total = formatPrice(payment.amountPaise);

  if (payment.state === 'CAPTURED') {
    return (
      <div role="status" className="card flex items-center gap-4 p-6">
        <Spinner label="Working" />
        <div>
          <p className="font-semibold">Payment received</p>
          <p className="text-sm text-ink-soft">Confirming your order…</p>
        </div>
      </div>
    );
  }

  if (payment.state === 'UNKNOWN') {
    return (
      <div role="status" className="card space-y-2 p-6">
        <p className="font-semibold">We are confirming your payment</p>
        <p className="text-sm text-ink-soft">
          Please do not pay again. If you were charged and the order is not placed, the amount is
          refunded automatically.
        </p>
      </div>
    );
  }

  if (payment.state === 'FAILED') {
    return (
      <div role="alert" className="card space-y-3 p-6">
        <p className="font-semibold">That payment did not go through</p>
        <p className="text-sm text-ink-soft">
          Nothing was charged. Your pickup window stays held for a short while.
        </p>
        {notice && <p className="text-sm text-terracotta">{notice}</p>}
        {payment.canRetry && (
          <Button onClick={() => void again()} loading={busy}>
            Try payment again
          </Button>
        )}
      </div>
    );
  }

  const demo = payment.provider === 'mock';
  return (
    <div className="card space-y-3 p-6">
      <h2 className="text-2xl">Pay {total}</h2>
      <p className="text-sm text-ink-soft">
        Your pickup window and food are held while you pay. Test mode: no real money is taken.
      </p>
      {demo ? (
        <p role="note" className="text-sm text-ink-soft">
          This installation uses the offline demo payment provider, so there is no payment window.
          Set <code>PAYMENT_PROVIDER=razorpay</code> with Razorpay test keys to try a full payment.
        </p>
      ) : (
        <Button onClick={() => void pay()} loading={busy} disabled={payment.state !== 'CREATED'}>
          Pay {total}
        </Button>
      )}
      {notice && (
        <p aria-live="polite" className="text-sm text-ink-soft">
          {notice}
        </p>
      )}
    </div>
  );
}
