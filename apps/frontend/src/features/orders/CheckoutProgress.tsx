import { motion, useReducedMotion } from 'framer-motion';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { useCartStore } from '../../store/cart';
import { useOrder } from './hooks';
import { failureMessage } from './types';

function Checkmark() {
  const reduce = useReducedMotion();
  return (
    <motion.svg
      viewBox="0 0 52 52"
      width="72"
      height="72"
      aria-hidden
      className="text-olive"
      initial={reduce ? false : { scale: 0.4, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 260, damping: 18 }}
    >
      <circle cx="26" cy="26" r="24" fill="none" stroke="currentColor" strokeWidth="3" />
      <path
        d="M15 27l8 8 14-16"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </motion.svg>
  );
}

/**
 * Follows an accepted checkout until it settles. The order is only reported as placed once the
 * server says so: accepting the request (202) is not a confirmation.
 */
export function CheckoutProgress({ orderId }: { orderId: string }) {
  const { status, order, error, notFound } = useOrder(orderId);
  const completeCheckout = useCartStore((s) => s.completeCheckout);
  const clear = useCartStore((s) => s.clear);
  const newAttempt = useCartStore((s) => s.newAttempt);
  const placed = order?.status === 'PLACED';

  useEffect(() => {
    if (placed) completeCheckout();
  }, [placed, completeCheckout]);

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
        <p className="text-sm text-ink-soft">You have not been charged and nothing is reserved.</p>
        <Button onClick={newAttempt}>Back to my cart</Button>
      </div>
    );
  }

  return (
    <div className="card space-y-4 p-6 text-center" role="status">
      <div className="flex justify-center">
        <Checkmark />
      </div>
      <h2 className="text-3xl">Order placed</h2>
      {order.tokenNumber !== null && (
        <p>
          Your token number is{' '}
          <span className="text-4xl font-semibold text-maroon" data-testid="token">
            {order.tokenNumber}
          </span>
        </p>
      )}
      <p className="text-sm text-ink-soft">Pay at the counter when you collect your food.</p>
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
