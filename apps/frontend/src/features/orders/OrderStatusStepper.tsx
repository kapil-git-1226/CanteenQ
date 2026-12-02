import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AnimatedCheck } from '../../components/ui/AnimatedCheck';
import { STATUS_LABEL, type OrderStatus } from './types';

/** The happy path of an order. "Confirming" is the pending checkout state before PLACED. */
const STEPS = [
  { key: 'CONFIRMING', label: 'Confirming' },
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'READY', label: 'Ready' },
  { key: 'PICKED_UP', label: 'Picked up' },
] as const;

/** Index of the active step, or null when the order is off the happy path (failed, cancelled). */
export function stepIndex(status: OrderStatus): number | null {
  switch (status) {
    case 'PENDING_CHECKOUT':
      return 0;
    case 'PLACED':
      return 1;
    case 'ACCEPTED':
      return 2;
    case 'PREPARING':
      return 3;
    case 'READY':
      return 4;
    case 'PICKED_UP':
      return 5;
    default:
      return null;
  }
}

const STATUS_TEXT: Partial<Record<OrderStatus, string>> = {
  PENDING_CHECKOUT: 'Holding your pickup window and your food…',
  PLACED: 'Your order is in. The kitchen will accept it shortly.',
  ACCEPTED: 'The kitchen has accepted your order.',
  PREPARING: 'Your food is being prepared.',
  READY: 'Your order is ready for pickup.',
  PICKED_UP: 'Enjoy your meal!',
  COMPENSATING: 'Releasing your reservation…',
  CANCEL_PENDING: 'Cancelling and releasing your reservation…',
  FAILED: 'This order was not placed. Nothing is reserved.',
  CANCELLED: 'This order was cancelled.',
  NO_SHOW: 'This order was not collected in time.',
};

/**
 * Order tracking stepper (planning.md section 10.2): the progress line fills with an animated
 * `scaleX`, the active step pulses softly, completed steps get an animated check and the status
 * text cross-fades. A pending checkout is the first step, so the pending view is the same
 * component. Orders that leave the happy path show only the cross-fading status text.
 */
export function OrderStatusStepper({ status }: { status: OrderStatus }) {
  const reduce = useReducedMotion();
  const active = stepIndex(status);
  const fill = active === null ? 0 : active / (STEPS.length - 1);

  return (
    <div className="space-y-4">
      {active !== null && (
        <ol aria-label="Order progress" className="relative flex justify-between">
          <span aria-hidden className="absolute left-4 right-4 top-4 h-0.5 bg-line" />
          <motion.span
            aria-hidden
            className="absolute left-4 top-4 h-0.5 origin-left bg-olive"
            style={{ width: 'calc(100% - 2rem)' }}
            initial={reduce ? false : { scaleX: 0 }}
            animate={{ scaleX: fill }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
          />
          {STEPS.map((s, i) => {
            const done = i < active;
            const current = i === active;
            return (
              <li
                key={s.key}
                aria-current={current ? 'step' : undefined}
                className="relative z-10 flex w-16 flex-col items-center gap-1 text-center"
              >
                <motion.span
                  className={`flex h-8 w-8 items-center justify-center rounded-pill border-2 bg-paper ${
                    done || current ? 'border-olive' : 'border-line'
                  }`}
                  animate={
                    current && !reduce && status !== 'PICKED_UP'
                      ? { scale: [1, 1.15, 1] }
                      : { scale: 1 }
                  }
                  transition={
                    current && !reduce
                      ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' }
                      : { duration: 0.2 }
                  }
                >
                  {done || (current && status === 'PICKED_UP') ? (
                    <AnimatedCheck size={20} drawCircle={false} />
                  ) : (
                    <span
                      className={`h-2.5 w-2.5 rounded-pill ${current ? 'bg-olive' : 'bg-line'}`}
                    />
                  )}
                </motion.span>
                <span className={`text-xs ${current ? 'font-semibold text-ink' : 'text-ink-soft'}`}>
                  {s.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <div aria-live="polite" className="min-h-[1.5rem]">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={status}
            initial={reduce ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            aria-label={`Status: ${STATUS_LABEL[status]}`}
          >
            {STATUS_TEXT[status] ?? STATUS_LABEL[status]}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
}
