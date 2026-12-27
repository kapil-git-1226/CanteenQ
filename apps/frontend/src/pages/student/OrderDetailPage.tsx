import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { formatPrice } from '../../features/catalog/types';
import { cancelOrder } from '../../features/orders/api';
import { paymentSummary } from '../../features/payments/types';
import { useOrder } from '../../features/orders/hooks';
import { STATUS_LABEL, failureMessage, type OrderStatus } from '../../features/orders/types';
import { toApiError } from '../../lib/api';
import { checkInOrder } from '../../features/staff/api';
import { OrderStatusStepper, stepIndex } from '../../features/orders/OrderStatusStepper';
import { STATUS_TONE } from './OrderHistory';

/** Orders that are still on their way to pickup (before collected), including pending ones. */
const isTrackable = (s: OrderStatus): boolean => {
  const i = stepIndex(s);
  return i !== null && s !== 'PICKED_UP';
};
const formatTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function OrderDetailPage() {
  const { id = '' } = useParams();
  const { status, order, error, notFound, setOrder } = useOrder(id);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const [arriving, setArriving] = useState(false);
  const [arrivalError, setArrivalError] = useState<string | null>(null);
  /** Optional: lets the kitchen see you arrived. Recorded, never inferred. */
  async function arrive() {
    setArriving(true);
    setArrivalError(null);
    try {
      setOrder(await checkInOrder(id));
    } catch (err) {
      setArrivalError(toApiError(err).message);
    } finally {
      setArriving(false);
    }
  }

  async function doCancel() {
    setCancelling(true);
    setCancelError(null);
    try {
      setOrder(await cancelOrder(id));
      setConfirming(false);
    } catch (err) {
      setCancelError(toApiError(err).message);
    } finally {
      setCancelling(false);
    }
  }

  return (
    <section aria-labelledby="order-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="order-heading" className="text-4xl">
          Order
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
        <Link to="/app/profile" className="text-sm font-medium text-maroon underline">
          Back to profile
        </Link>
      </div>

      {notFound && (
        <div role="alert" className="card p-6">
          We could not find that order.
        </div>
      )}
      {status === 'error' && !order && (
        <div role="alert" className="card p-6 text-terracotta">
          {error ?? 'Could not load this order.'}
        </div>
      )}
      {status === 'loading' && !order && (
        <div role="status" aria-label="Loading order" className="skeleton h-40 w-full" />
      )}

      {order && (
        <div className="card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Badge tone={STATUS_TONE[order.status] ?? 'neutral'}>
              {STATUS_LABEL[order.status]}
            </Badge>
            {order.tokenNumber !== null && (
              <p>
                Token{' '}
                <span className="text-3xl font-semibold text-maroon">{order.tokenNumber}</span>
              </p>
            )}
          </div>

          <OrderStatusStepper status={order.status} />
          {order.status === 'FAILED' && <p role="alert">{failureMessage(order.failureReason)}</p>}
          {(order.paymentMethod === 'ONLINE' ||
            order.paymentStatus === 'PAID_AT_COUNTER' ||
            isTrackable(order.status)) && (
            <p className="text-sm text-ink-soft" data-testid="payment-summary">
              {paymentSummary(order.paymentMethod, order.paymentStatus)}
            </p>
          )}
          {isTrackable(order.status) && (
            <p className="text-sm text-ink-soft" data-testid="ready-estimate">
              Estimated ready by {formatTime(order.slotStartsAt)} (start of your pickup window)
            </p>
          )}

          {order.pickupCode && (
            <div className="space-y-3">
              {/* The QR holds only the opaque code: no name, no order details. */}
              <div className="inline-block rounded-card bg-white p-3" data-testid="pickup-qr">
                <QRCodeSVG
                  value={order.pickupCode}
                  size={176}
                  level="M"
                  title="Pickup QR code"
                  role="img"
                />
              </div>
              <p className="text-sm text-ink-soft">Pickup code</p>
              <p className="font-mono text-xl tracking-widest" data-testid="pickup-code">
                {order.pickupCode}
              </p>
            </div>
          )}

          <div>
            <p className="text-sm text-ink-soft">
              Pickup {new Date(order.slotStartsAt).toLocaleString()}
            </p>
            <ul aria-label="Items" className="mt-2 divide-y divide-line">
              {order.items.map((i) => (
                <li key={i.menuItemId} className="flex justify-between py-2">
                  <span>
                    {i.qty} × {i.name ?? i.menuItemId}
                  </span>
                  {i.pricePaise !== null && <span>{formatPrice(i.pricePaise * i.qty)}</span>}
                </li>
              ))}
            </ul>
            {order.totalPaise !== null && (
              <p className="mt-2 flex justify-between font-semibold">
                <span>Total</span>
                <span>{formatPrice(order.totalPaise)}</span>
              </p>
            )}
          </div>

          <ol aria-label="History" className="space-y-1 text-sm text-ink-soft">
            {order.history.map((h, i) => (
              <li key={i}>
                {new Date(h.at).toLocaleTimeString()} · {STATUS_LABEL[h.status]}
                {h.note ? ` · ${h.note}` : ''}
              </li>
            ))}
          </ol>

          {isTrackable(order.status) && order.status !== 'PENDING_CHECKOUT' && (
            <div className="space-y-1">
              {order.checkInAt ? (
                <p className="text-sm text-olive" role="status">
                  You told the kitchen you are here ({formatTime(order.checkInAt)}).
                </p>
              ) : (
                <>
                  <Button variant="secondary" loading={arriving} onClick={() => void arrive()}>
                    I am here
                  </Button>
                  {arrivalError && (
                    <p role="alert" className="text-terracotta">
                      {arrivalError}
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {order.canCancel && (
            <Button variant="danger" onClick={() => setConfirming(true)}>
              Cancel order
            </Button>
          )}
        </div>
      )}

      <Modal open={confirming} title="Cancel this order?" onClose={() => setConfirming(false)}>
        <div className="space-y-4">
          <p>Your pickup window and food are released so others can have them.</p>
          {cancelError && (
            <p role="alert" className="text-terracotta">
              {cancelError}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" loading={cancelling} onClick={() => void doCancel()}>
              Yes, cancel order
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Keep order
            </Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
