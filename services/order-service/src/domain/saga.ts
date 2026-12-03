import { ORDER_FAILURE_REASONS, type OrderFailureReason } from '@canteenq/contracts';

/**
 * The checkout (and cancellation) saga as a pure state machine (planning.md section 5). It holds
 * no I/O: given the saga's recorded state and one reply, it says what the next state is, which
 * commands to send and which effects to apply to the order. The service layer persists the result
 * in one transaction, so a crash can never leave a step half-recorded.
 *
 * Rules that make it safe under at-least-once, unordered delivery:
 *  - A reply is acted on only in the state and step that expects it. Duplicate and stale replies
 *    are ignored, never regress the saga, and never throw.
 *  - Any failure sends releases for BOTH resources, including one that may never have been
 *    taken: a release for an unknown order leaves a tombstone, so a late reserve cannot succeed.
 *  - Compensation ends (FAILED or CANCELLED) only when both releases are acknowledged.
 */
export type SagaKind = 'checkout' | 'cancel';
export type SagaState = 'RUNNING' | 'COMPENSATING' | 'COMPLETED' | 'FAILED' | 'NEEDS_REVIEW';
export type SagaStep =
  'RESERVE_SLOT' | 'RESERVE_STOCK' | 'PAYMENT' | 'CONFIRM' | 'RELEASE' | 'DONE';

export interface SagaFlags {
  slotConfirmed: boolean;
  inventoryConfirmed: boolean;
  slotReleased: boolean;
  inventoryReleased: boolean;
  /** An online order: after the stock is held the saga waits for a verified captured payment. */
  online?: boolean;
  /** A verified capture was seen, so any compensation must also refund it. */
  paymentCaptured?: boolean;
}

export interface SagaView {
  kind: SagaKind;
  state: SagaState;
  step: SagaStep;
  flags: SagaFlags;
  failureReason: OrderFailureReason | null;
}

export type SagaCommand =
  | 'slot.reserve'
  | 'inventory.reserve'
  | 'slot.confirm'
  | 'inventory.confirm'
  | 'slot.release'
  | 'inventory.release'
  | 'payment.initiate'
  | 'payment.refund';

export interface PricedItem {
  menuItemId: string;
  name: string;
  pricePaise: number;
  qty: number;
}

export type SagaReply =
  | { type: 'slot.reserved' }
  | { type: 'slot.confirmed' }
  | { type: 'slot.released' }
  | { type: 'slot.expired' }
  | { type: 'slot.reservation_failed'; reasonCode: string }
  | { type: 'inventory.reserved'; items: PricedItem[]; totalPaise: number }
  | { type: 'inventory.confirmed' }
  | { type: 'inventory.released' }
  | { type: 'inventory.expired' }
  | { type: 'inventory.reservation_failed'; reasonCode: string }
  | { type: 'payment.initiated' }
  | { type: 'payment.captured' }
  | { type: 'payment.failed' }
  | { type: 'payment.unknown' };

export type SagaEffect =
  | { kind: 'BEGIN_COMPENSATION'; reason: OrderFailureReason }
  | { kind: 'PRICE'; items: PricedItem[]; totalPaise: number }
  | { kind: 'PLACE' }
  | { kind: 'FAIL'; reason: OrderFailureReason }
  | { kind: 'CANCELLED' }
  /** Record how the customer's payment stands on the order (no status change, no version bump). */
  | { kind: 'PAYMENT_STATUS'; status: string };

export interface Transition {
  saga: SagaView;
  commands: SagaCommand[];
  effects: SagaEffect[];
  /** False for a duplicate or stale reply: nothing to persist. */
  changed: boolean;
}

export const initialFlags = (): SagaFlags => ({
  slotConfirmed: false,
  inventoryConfirmed: false,
  slotReleased: false,
  inventoryReleased: false,
});

export function newCheckoutSaga(online = false): SagaView {
  return {
    kind: 'checkout',
    state: 'RUNNING',
    step: 'RESERVE_SLOT',
    flags: { ...initialFlags(), online, paymentCaptured: false },
    failureReason: null,
  };
}

/** A cancellation is compensation from the start: release both, then finish. */
export function newCancelSaga(): SagaView {
  return {
    kind: 'cancel',
    state: 'COMPENSATING',
    step: 'RELEASE',
    flags: initialFlags(),
    failureReason: null,
  };
}

/** Reasons a reservation command can fail for that the client should see as such. */
export function mapFailureReason(code: string): OrderFailureReason {
  return (ORDER_FAILURE_REASONS as readonly string[]).includes(code)
    ? (code as OrderFailureReason)
    : 'UNKNOWN';
}

const ignored = (saga: SagaView): Transition => ({
  saga,
  commands: [],
  effects: [],
  changed: false,
});

/** Move to COMPENSATING and release both resources. */
export function beginCompensation(saga: SagaView, reason: OrderFailureReason): Transition {
  if (saga.state !== 'RUNNING') return ignored(saga);
  return {
    saga: {
      ...saga,
      state: 'COMPENSATING',
      step: 'RELEASE',
      failureReason: reason,
      flags: { ...saga.flags, slotReleased: false, inventoryReleased: false },
    },
    // Money already taken goes back as part of the same decision; the refund is tracked by the
    // payment service and does not hold the checkout open.
    commands: [
      'slot.release',
      'inventory.release',
      ...(saga.flags.paymentCaptured ? (['payment.refund'] as const) : []),
    ],
    effects: [
      { kind: 'BEGIN_COMPENSATION', reason },
      ...(saga.flags.paymentCaptured
        ? ([{ kind: 'PAYMENT_STATUS', status: 'REFUND_PENDING' }] as const)
        : []),
    ],
    changed: true,
  };
}

function finishCompensation(saga: SagaView): Transition {
  const done: SagaView = {
    ...saga,
    state: saga.kind === 'cancel' ? 'COMPLETED' : 'FAILED',
    step: 'DONE',
  };
  return {
    saga: done,
    commands: [],
    effects:
      saga.kind === 'cancel'
        ? [{ kind: 'CANCELLED' }]
        : [{ kind: 'FAIL', reason: saga.failureReason ?? 'UNKNOWN' }],
    changed: true,
  };
}

function onCompensationReply(saga: SagaView, reply: SagaReply): Transition {
  // A payment captured after compensation began (a late capture) is refunded, never rebooked.
  if (reply.type === 'payment.captured' && saga.kind === 'checkout') {
    if (saga.flags.paymentCaptured) return ignored(saga);
    return {
      saga: { ...saga, flags: { ...saga.flags, paymentCaptured: true } },
      commands: ['payment.refund'],
      effects: [{ kind: 'PAYMENT_STATUS', status: 'REFUND_PENDING' }],
      changed: true,
    };
  }
  if (reply.type !== 'slot.released' && reply.type !== 'inventory.released') return ignored(saga);
  const flags: SagaFlags = {
    ...saga.flags,
    slotReleased: saga.flags.slotReleased || reply.type === 'slot.released',
    inventoryReleased: saga.flags.inventoryReleased || reply.type === 'inventory.released',
  };
  if (
    flags.slotReleased === saga.flags.slotReleased &&
    flags.inventoryReleased === saga.flags.inventoryReleased
  ) {
    return ignored(saga); // a duplicate acknowledgement
  }
  const next: SagaView = { ...saga, state: 'COMPENSATING', flags };
  if (flags.slotReleased && flags.inventoryReleased) return finishCompensation(next);
  return { saga: next, commands: [], effects: [], changed: true };
}

function onRunningReply(saga: SagaView, reply: SagaReply): Transition {
  const { step, flags } = saga;
  switch (reply.type) {
    case 'slot.reserved':
      if (step !== 'RESERVE_SLOT') return ignored(saga);
      return {
        saga: { ...saga, step: 'RESERVE_STOCK' },
        commands: ['inventory.reserve'],
        effects: [],
        changed: true,
      };

    case 'inventory.reserved':
      if (step !== 'RESERVE_STOCK') return ignored(saga);
      // An online order is confirmed only after a verified capture; a counter order goes straight on.
      if (flags.online) {
        return {
          saga: { ...saga, step: 'PAYMENT' },
          commands: ['payment.initiate'],
          effects: [{ kind: 'PRICE', items: reply.items, totalPaise: reply.totalPaise }],
          changed: true,
        };
      }
      return {
        saga: { ...saga, step: 'CONFIRM' },
        commands: ['slot.confirm', 'inventory.confirm'],
        effects: [{ kind: 'PRICE', items: reply.items, totalPaise: reply.totalPaise }],
        changed: true,
      };

    case 'payment.initiated':
    case 'payment.failed':
    case 'payment.unknown': {
      // Informational while waiting for payment: show the customer where it stands. A failed
      // attempt can be retried until the deadline, so the saga keeps waiting.
      if (step !== 'PAYMENT') return ignored(saga);
      const status =
        reply.type === 'payment.initiated'
          ? 'PENDING'
          : reply.type === 'payment.failed'
            ? 'FAILED'
            : 'UNKNOWN';
      return {
        saga,
        commands: [],
        effects: [{ kind: 'PAYMENT_STATUS', status }],
        changed: true,
      };
    }

    case 'payment.captured':
      if (step !== 'PAYMENT') return ignored(saga);
      return {
        saga: { ...saga, step: 'CONFIRM', flags: { ...flags, paymentCaptured: true } },
        commands: ['slot.confirm', 'inventory.confirm'],
        effects: [{ kind: 'PAYMENT_STATUS', status: 'CAPTURED' }],
        changed: true,
      };

    case 'slot.reservation_failed':
      // Only a refusal of the step in flight matters; anything else is a late echo.
      if (step === 'RESERVE_SLOT')
        return beginCompensation(saga, mapFailureReason(reply.reasonCode));
      if (step === 'CONFIRM') return beginCompensation(saga, 'RESERVATION_EXPIRED');
      return ignored(saga);

    case 'inventory.reservation_failed':
      if (step === 'RESERVE_STOCK') {
        return beginCompensation(saga, mapFailureReason(reply.reasonCode));
      }
      if (step === 'CONFIRM') return beginCompensation(saga, 'RESERVATION_EXPIRED');
      return ignored(saga);

    case 'slot.expired':
      return flags.slotConfirmed ? ignored(saga) : beginCompensation(saga, 'RESERVATION_EXPIRED');

    case 'inventory.expired':
      return flags.inventoryConfirmed
        ? ignored(saga)
        : beginCompensation(saga, 'RESERVATION_EXPIRED');

    case 'slot.confirmed':
    case 'inventory.confirmed': {
      if (step !== 'CONFIRM') return ignored(saga);
      const next: SagaFlags = {
        ...flags,
        slotConfirmed: flags.slotConfirmed || reply.type === 'slot.confirmed',
        inventoryConfirmed: flags.inventoryConfirmed || reply.type === 'inventory.confirmed',
      };
      if (
        next.slotConfirmed === flags.slotConfirmed &&
        next.inventoryConfirmed === flags.inventoryConfirmed
      ) {
        return ignored(saga);
      }
      if (next.slotConfirmed && next.inventoryConfirmed) {
        // Both confirmations are in: the order may now be placed. This is the only way to PLACED.
        return {
          saga: { ...saga, state: 'COMPLETED', step: 'DONE', flags: next },
          commands: [],
          effects: [{ kind: 'PLACE' }],
          changed: true,
        };
      }
      return { saga: { ...saga, flags: next }, commands: [], effects: [], changed: true };
    }

    default:
      return ignored(saga); // released replies mean nothing while still reserving
  }
}

/** Apply one reply to the saga. Pure: returns the next state and what to do, or "ignored". */
export function applyReply(saga: SagaView, reply: SagaReply): Transition {
  switch (saga.state) {
    case 'RUNNING':
      return onRunningReply(saga, reply);
    case 'COMPENSATING':
    case 'NEEDS_REVIEW':
      // A late release acknowledgement can still resolve a saga that was flagged for review.
      return onCompensationReply(saga, reply);
    default:
      return ignored(saga);
  }
}

/** The commands whose reply is still outstanding, to re-send when none has arrived in time. */
export function commandsToResend(saga: SagaView): SagaCommand[] {
  if (saga.state === 'RUNNING') {
    switch (saga.step) {
      case 'RESERVE_SLOT':
        return ['slot.reserve'];
      case 'RESERVE_STOCK':
        return ['inventory.reserve'];
      case 'PAYMENT':
        // Idempotent: the payment service answers a repeat with the attempt's current state.
        return ['payment.initiate'];
      case 'CONFIRM':
        return [
          ...(saga.flags.slotConfirmed ? [] : (['slot.confirm'] as const)),
          ...(saga.flags.inventoryConfirmed ? [] : (['inventory.confirm'] as const)),
        ];
      default:
        return [];
    }
  }
  if (saga.state === 'COMPENSATING') {
    return [
      ...(saga.flags.slotReleased ? [] : (['slot.release'] as const)),
      ...(saga.flags.inventoryReleased ? [] : (['inventory.release'] as const)),
    ];
  }
  return [];
}

/** Delay before the next re-send: grows with each unanswered attempt, capped. */
export function nextAttemptDelayMs(attempts: number, baseMs: number, capMs = 60_000): number {
  return Math.min(capMs, baseMs * 2 ** Math.max(0, attempts - 1));
}

export const isActive = (state: SagaState): boolean =>
  state === 'RUNNING' || state === 'COMPENSATING';
