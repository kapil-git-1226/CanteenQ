import { motion, useReducedMotion } from 'framer-motion';
import { spring } from '../../lib/motion';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { AnimatedCheck } from '../../components/ui/AnimatedCheck';
import { Spinner } from '../../components/ui/Spinner';
import { useCartStore } from '../../store/cart';
import { PaymentPanel } from '../payments/PaymentPanel';
import { refundMessage } from '../payments/types';
import { useOrder } from './hooks';
import { failureMessage, isKitchenLive, STATUS_LABEL } from './types';

/**
 * Follows an accepted checkout until it settles. The order is only reported as placed once the
 * server says so: accepting the request (202) is not a confirmation.
 */
export function CheckoutProgress({ orderId }: { orderId: string }) {
  const { status, order, error, notFound } = useOrder(orderId);
  const completeCheckout = useCartStore((s) => s.completeCheckout);
  const clear = useCartStore((s) => s.clear);
  const newAttempt = useCartStore((s) => s.newAttempt);
  const reduce = useReducedMotion();
  const confirmed = order !== null && (isKitchenLive(order.status) || order.tokenNumber !== null);

  useEffect(() => {
    if (confirmed) completeCheckout();
  }, [confirmed, completeCheckout]);

  if (notFound) {
    return (
      <div role="alert" className="card space-y-3 p-6">
        <p>We could not find that order.</p>
        <Button onClick={newAttempt}>Back to my cart</Button>
      </div>
    );
  }
  if (!order) {
    return status === 'error' ? (
      <div role="alert" className="card p-6 text-terracotta">
        {error ?? 'Could not check your order.'}
      </div>
    ) : (
      <div role="status" aria-label="Loading order" className="skeleton h-32 w-full" />
    );
  }

  // An online order that is priced (food and window held) is now waiting for its payment.
  if (
    order.status === 'PENDING_CHECKOUT' &&
    order.paymentMethod === 'ONLINE' &&
    order.totalPaise !== null
  ) {
    return <PaymentPanel orderId={order.id} />;
  }

  if (order.status === 'PENDING_CHECKOUT' || order.status === 'COMPENSATING') {
    const releasing = order.status === 'COMPENSATING';
    return (
      <div aria-live="polite" className="card flex items-center gap-4 p-6">
        <Spinner label="Working" />
        <div>
          <p className="font-semibold">
            {releasing ? 'Releasing your reservation…' : 'Confirming your order…'}
          </p>
          <p className="text-sm text-ink-soft">
            {releasing
              ? 'Something could not be reserved, so we are putting everything back.'
              : 'Holding your pickup window and your food. This takes a few seconds.'}
          </p>
          {error && <p className="mt-1 text-sm text-terracotta">{error} Still trying…</p>}
        </div>
      </div>
    );
  }

  if (order.status === 'FAILED') {
    return (
      <div role="alert" className="card space-y-4 p-6">
        <h2 className="text-2xl">Your order was not placed</h2>
        <p>{failureMessage(order.failureReason)}</p>
        <p className="text-sm text-ink-soft">
          {order.paymentMethod === 'ONLINE'
            ? (refundMessage(order.paymentStatus) ?? 'Nothing is reserved.')
            : 'You have not been charged and nothing is reserved.'}
        </p>
        <Button onClick={newAttempt}>Back to my cart</Button>
      </div>
    );
  }

  if (!isKitchenLive(order.status)) {
    return (
      <div className="card space-y-4 p-6">
        <h2 className="text-2xl">{STATUS_LABEL[order.status]}</h2>
        <Link to={`/app/orders/${order.id}`} onClick={newAttempt} className="text-maroon underline">
          View order
        </Link>
      </div>
    );
  }

  return (
    <div className="card space-y-4 p-6 text-center" role="status">
      <div className="flex justify-center">
        <AnimatedCheck />
      </div>
      <h2 className="text-3xl">Order placed</h2>
      {order.tokenNumber !== null && (
        <p>
          Your token number is{' '}
          <motion.span
            className="inline-block text-4xl font-semibold text-maroon"
            data-testid="token"
            initial={reduce ? false : { scale: 0.3, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ ...spring, delay: reduce ? 0 : 0.6 }}
          >
            {order.tokenNumber}
          </motion.span>
        </p>
      )}
      <p className="text-sm text-ink-soft">
        {order.paymentMethod === 'ONLINE'
          ? 'Paid online. Just show your token when you collect your food.'
          : 'Pay at the counter when you collect your food.'}
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Link
          to={`/app/orders/${order.id}`}
          onClick={clear}
          className="inline-flex min-h-[44px] items-center rounded-control bg-maroon px-5 text-sm font-medium text-white"
        >
          View order
        </Link>
        <Link
          to="/app/menu"
          onClick={clear}
          className="inline-flex min-h-[44px] items-center rounded-control border border-line px-5 text-sm font-medium"
        >
          Order more
        </Link>
      </div>
    </div>
  );
}
