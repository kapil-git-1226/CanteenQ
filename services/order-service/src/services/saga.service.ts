import type { ClientSession } from 'mongoose';
import {
  applyReply,
  beginCompensation,
  commandsToResend,
  nextAttemptDelayMs,
  type SagaReply,
  type SagaView,
  type Transition,
} from '../domain/saga.js';
import { derivePickupCode, hashPickupCode } from '../domain/pickup-code.js';
import type { OrderRecord } from '../models/order.model.js';
import type { SagaRecord } from '../models/saga.model.js';
import type { CounterRepository } from '../repositories/counter.repository.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { SagaRepository } from '../repositories/saga.repository.js';
import type { OrderEventsService } from './events.service.js';

export interface SagaTuning {
  pickupCodeSecret: string;
  stepTimeoutMs: number;
  maxAttempts: number;
}

/** Everything the order service learns from other services: saga replies plus refund outcomes. */
export type IncomingReply =
  SagaReply | { type: 'payment.refunded' } | { type: 'payment.refund_failed' };

export type RecoveryOutcome = 'noop' | 'resent' | 'compensating' | 'needs_review';

const toView = (s: SagaRecord): SagaView => ({
  kind: s.kind,
  state: s.state,
  step: s.step,
  flags: s.flags,
  failureReason: s.failureReason,
});

/**
 * Drives the checkout and cancellation sagas. Every method runs inside the caller's transaction,
 * so the saga row, the order row, the token counter and the outbox commands commit together or not
 * at all. Business outcomes are state changes; only infrastructure failures throw, which makes the
 * broker redeliver the reply.
 */
export class SagaService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly sagas: SagaRepository,
    private readonly counters: CounterRepository,
    private readonly events: OrderEventsService,
    private readonly tuning: SagaTuning,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Apply one reply from the slot, catalog or payment service. Stale and duplicate replies change
   * nothing. Refund outcomes are tracked on the order only: a refund never holds a checkout open.
   */
  async handleReply(reply: IncomingReply, orderId: string, session: ClientSession): Promise<void> {
    if (reply.type === 'payment.refunded' || reply.type === 'payment.refund_failed') {
      await this.orders.setPaymentStatus(
        orderId,
        reply.type === 'payment.refunded' ? 'REFUNDED' : 'REFUND_FAILED',
        session,
      );
      return;
    }
    const saga = await this.sagas.findActiveByOrderId(orderId, session);
    if (!saga) {
      await this.onSettledReply(reply, orderId, session);
      return;
    }
    const order = await this.orders.findById(orderId, session);
    if (!order) return;
    const transition = applyReply(toView(saga), reply);
    if (!transition.changed) return;
    await this.persist(saga, order, transition, session);
  }

  /**
   * A reply for an order whose saga has already settled. The only one that matters is a payment
   * captured after the order failed or was cancelled: the money goes back, the order is not
   * rebooked. A capture for an order that was placed is just a duplicate.
   */
  private async onSettledReply(
    reply: IncomingReply,
    orderId: string,
    session: ClientSession,
  ): Promise<void> {
    if (reply.type !== 'payment.captured') return;
    const order = await this.orders.findById(orderId, session);
    if (!order || order.paymentMethod !== 'ONLINE') return;
    if (!['FAILED', 'CANCELLED', 'CANCEL_PENDING'].includes(order.status)) return;
    const marked = await this.orders.setPaymentStatus(orderId, 'REFUND_PENDING', session);
    if (!marked) return; // a refund is already under way or done
    await this.events.command('payment.refund', marked, { deadline: this.clock() }, session);
  }

  /** Write a transition: saga row, then effects on the order, then the commands it calls for. */
  private async persist(
    saga: SagaRecord,
    order: OrderRecord,
    t: Transition,
    session: ClientSession,
  ): Promise<void> {
    const now = this.clock();
    const stillActive = t.saga.state === 'RUNNING' || t.saga.state === 'COMPENSATING';
    const saved = await this.sagas.save(
      saga,
      {
        view: t.saga,
        attempts: 0,
        // A new step waits one step-timeout for its reply before it is re-sent.
        nextAttemptAt: stillActive ? new Date(now.getTime() + this.tuning.stepTimeoutMs) : now,
      },
      session,
    );
    if (!saved) throw new Error(`saga ${saga._id.toString()} changed concurrently`);

    let current = order;
    for (const effect of t.effects) {
      switch (effect.kind) {
        case 'PRICE': {
          const priced = await this.orders.setPricing(
            order._id.toString(),
            effect.items.map((i) => ({
              menuItemId: i.menuItemId,
              name: i.name,
              pricePaise: i.pricePaise,
              qty: i.qty,
            })),
            effect.totalPaise,
            session,
          );
          if (priced) current = priced;
          break;
        }
        case 'BEGIN_COMPENSATION': {
          const next = await this.orders.transition(
            order._id.toString(),
            'PENDING_CHECKOUT',
            { status: 'COMPENSATING', failureReason: effect.reason, note: effect.reason },
            now,
            session,
          );
          if (next) current = next;
          break;
        }
        case 'PAYMENT_STATUS': {
          const updated = await this.orders.setPaymentStatus(
            order._id.toString(),
            effect.status,
            session,
          );
          if (updated) current = { ...current, paymentStatus: updated.paymentStatus };
          break;
        }
        case 'PLACE':
          current = await this.place(current, session, now);
          break;
        case 'FAIL': {
          const failed = await this.orders.transition(
            order._id.toString(),
            ['PENDING_CHECKOUT', 'COMPENSATING'],
            {
              status: 'FAILED',
              failureReason: effect.reason,
              note: 'Reservations released',
            },
            now,
            session,
          );
          if (failed) {
            current = failed;
            await this.events.orderEvent('order.failed', failed, session);
          }
          break;
        }
        case 'CANCELLED': {
          const cancelled = await this.orders.transition(
            order._id.toString(),
            'CANCEL_PENDING',
            { status: 'CANCELLED', note: 'Reservations released' },
            now,
            session,
          );
          if (cancelled) {
            current = cancelled;
            await this.events.orderEvent('order.cancelled', cancelled, session);
          }
          break;
        }
      }
    }
    const after = { deadline: saga.deadline };
    for (const command of t.commands) await this.events.command(command, current, after, session);
  }

  /**
   * The only way an order becomes PLACED. The token, the status change and the event commit in
   * this one transaction; the unique (outlet, date, token) index backs it up.
   */
  private async place(order: OrderRecord, session: ClientSession, now: Date): Promise<OrderRecord> {
    const token = await this.counters.nextToken(order.outletId, order.serviceDate, session);
    const code = derivePickupCode(this.tuning.pickupCodeSecret, order._id.toString());
    const placed = await this.orders.transition(
      order._id.toString(),
      'PENDING_CHECKOUT',
      {
        status: 'PLACED',
        tokenNumber: token,
        pickupCodeHash: hashPickupCode(code),
        note: 'Pickup window and food confirmed',
      },
      now,
      session,
    );
    // The saga only reaches here while RUNNING, which means the order is still PENDING_CHECKOUT.
    if (!placed) throw new Error(`order ${order._id.toString()} was not pending when placing`);
    await this.events.orderEvent('order.confirmed', placed, session);
    return placed;
  }

  /**
   * One recovery pass over a saga whose reply is overdue. A checkout past its deadline starts
   * compensation (releasing even outcomes we never heard about); otherwise the unanswered step's
   * commands are sent again (they are idempotent). A compensation that never gets acknowledged
   * is flagged for a person rather than retried forever.
   */
  async recoverOne(sagaId: string, session: ClientSession): Promise<RecoveryOutcome> {
    const now = this.clock();
    const saga = await this.sagas.findById(sagaId, session);
    if (!saga || (saga.state !== 'RUNNING' && saga.state !== 'COMPENSATING')) return 'noop';
    if (saga.nextAttemptAt.getTime() > now.getTime()) return 'noop'; // a reply moved it on
    const order = await this.orders.findById(saga.orderId, session);
    if (!order) return 'noop';
    const view = toView(saga);

    if (saga.state === 'RUNNING' && now.getTime() >= saga.deadline.getTime()) {
      const t = beginCompensation(view, 'CHECKOUT_TIMEOUT');
      await this.persist(saga, order, t, session);
      return 'compensating';
    }

    const attempts = saga.attempts + 1;
    if (saga.state === 'COMPENSATING' && attempts > this.tuning.maxAttempts) {
      await this.sagas.save(
        saga,
        {
          view: { ...view, state: 'NEEDS_REVIEW' },
          attempts,
          nextAttemptAt: now,
          lastError: 'compensation was not acknowledged; needs review',
        },
        session,
      );
      return 'needs_review';
    }

    await this.sagas.save(
      saga,
      {
        view,
        attempts,
        nextAttemptAt: new Date(
          now.getTime() + nextAttemptDelayMs(attempts, this.tuning.stepTimeoutMs),
        ),
      },
      session,
    );
    for (const command of commandsToResend(view)) {
      await this.events.command(command, order, saga, session);
    }
    return 'resent';
  }
}
