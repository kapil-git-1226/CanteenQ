import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { QtyStepper } from '../../features/cart/QtyStepper';
import { formatPrice } from '../../features/catalog/types';
import { createOrder } from '../../features/orders/api';
import { CheckoutProgress } from '../../features/orders/CheckoutProgress';
import { SlotPicker } from '../../features/slots/SlotPicker';
import { formatWindow } from '../../features/slots/types';
import { toApiError } from '../../lib/api';
import { useOnline } from '../../hooks/useOnline';
import { MAX_QTY_PER_ITEM, cartTotal, useCartStore } from '../../store/cart';

/** What to tell the student when the server refuses before creating an order. */
function refusalMessage(status: number | null, reason: string | null, fallback: string): string {
  if (status === 404 || status === 409) {
    if (reason === 'IDEMPOTENCY_KEY_REUSED')
      return 'Your cart changed. Please review it and try again.';
    return 'That pickup window is not available any more. Please choose another one.';
  }
  return fallback;
}

export function CheckoutPage() {
  const online = useOnline();
  const lines = useCartStore((s) => s.lines);
  const outletId = useCartStore((s) => s.outletId);
  const slot = useCartStore((s) => s.slot);
  const pendingOrderId = useCartStore((s) => s.pendingOrderId);
  const setQty = useCartStore((s) => s.setQty);
  const setSlot = useCartStore((s) => s.setSlot);
  const ensureKey = useCartStore((s) => s.ensureKey);
  const setPending = useCartStore((s) => s.setPending);
  const newAttempt = useCartStore((s) => s.newAttempt);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [method, setMethod] = useState<'PAY_AT_COUNTER' | 'ONLINE'>('PAY_AT_COUNTER');

  async function place() {
    if (!online || !navigator.onLine || !slot || !outletId) return;
    setError(null);
    setSubmitting(true);
    try {
      // The same key is sent on every retry of this attempt, so a lost response cannot double-order.
      const accepted = await createOrder(
        {
          outletId,
          slotId: slot.id,
          items: lines.map((l) => ({ menuItemId: l.menuItemId, qty: l.qty })),
          paymentMethod: method,
        },
        ensureKey(),
      );
      setPending(accepted.orderId);
    } catch (err) {
      const e = toApiError(err);
      setError(refusalMessage(e.status, e.reason, e.message));
      setRetry(true);
      if (e.reason === 'IDEMPOTENCY_KEY_REUSED') newAttempt();
      if (e.status === 404 || e.status === 409) setSlot(null);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section aria-labelledby="checkout-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="checkout-heading" className="text-4xl">
          Checkout
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
      </div>

      {pendingOrderId ? (
        online ? (
          <CheckoutProgress orderId={pendingOrderId} />
        ) : (
          <p role="status" className="card p-4">
            Reconnect to check whether your order was placed.
          </p>
        )
      ) : lines.length === 0 ? (
        <div className="card space-y-3 p-6">
          <p className="text-ink-soft">Your cart is empty.</p>
          <Link
            to="/app/menu"
            className="inline-flex min-h-[44px] items-center rounded-control bg-maroon px-5 text-sm font-medium text-white"
          >
            Browse the menu
          </Link>
        </div>
      ) : (
        <>
          <div className="card space-y-3 p-4">
            <h2 className="text-2xl">1. Review your order</h2>
            <ul aria-label="Order items" className="divide-y divide-line">
              {lines.map((l) => (
                <li key={l.menuItemId} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{l.name}</p>
                    <p className="text-sm text-ink-soft">{formatPrice(l.pricePaise * l.qty)}</p>
                  </div>
                  <QtyStepper
                    label={l.name}
                    qty={l.qty}
                    max={MAX_QTY_PER_ITEM}
                    onChange={(q) => setQty(l.menuItemId, q)}
                  />
                </li>
              ))}
            </ul>
            <p className="flex justify-between text-lg font-semibold">
              <span>Total</span>
              <span>{formatPrice(cartTotal(lines))}</span>
            </p>
          </div>

          <div className="space-y-3">
            <h2 className="text-2xl">2. Choose a pickup window</h2>
            {outletId && (
              <SlotPicker
                outletId={outletId}
                value={slot}
                onChange={setSlot}
                cartItems={online ? lines : undefined}
              />
            )}
          </div>

          <div className="card space-y-3 p-4">
            <h2 className="text-2xl">3. Confirm</h2>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Payment</legend>
              {(
                [
                  ['PAY_AT_COUNTER', 'Pay at the counter when you collect'],
                  ['ONLINE', 'Pay online now (test mode, no real money)'],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-control border border-line px-3"
                >
                  <input
                    type="radio"
                    name="payment-method"
                    value={value}
                    checked={method === value}
                    onChange={() => setMethod(value)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            <p aria-live="polite">
              {slot ? `Pickup: ${formatWindow(slot)}` : 'Choose a pickup window to continue.'}
            </p>
            {error && (
              <p role="alert" className="text-terracotta">
                {error}
              </p>
            )}
            <Button onClick={() => void place()} disabled={!online || !slot} loading={submitting}>
              {retry && slot ? 'Try again' : 'Place order'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
