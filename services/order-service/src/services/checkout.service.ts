import type { CheckoutRequest } from '@canteenq/contracts';
import { AppError, runInTransaction } from '@canteenq/http-common';
import { CartError, prepareCheckout } from '../domain/checkout.js';
import { newCancelSaga, newCheckoutSaga } from '../domain/saga.js';
import type { OrderRecord } from '../models/order.model.js';
import { isDuplicateKeyError } from '../repositories/mongo-errors.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { SagaRepository } from '../repositories/saga.repository.js';
import type { OrderEventsService } from './events.service.js';
import type { SlotSource } from './slot-client.js';

export interface CheckoutTuning {
  checkoutDeadlineMs: number;
  checkoutMinRemainingMs: number;
  sagaStepTimeoutMs: number;
}

export interface CheckoutResult {
  order: OrderRecord;
  /** False when this request was a retry that matched an order created earlier. */
  created: boolean;
}

const idempotencyConflict = () =>
  new AppError('CONFLICT', 'This Idempotency-Key was already used for a different order', {
    reason: 'IDEMPOTENCY_KEY_REUSED',
  });

/**
 * Creates orders and starts their checkout saga, and cancels placed orders. Nothing here talks to
 * the slot or catalog service over the network except one advisory slot read: the reservations
 * themselves are commands sent later through the outbox.
 */
export class CheckoutService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly sagas: SagaRepository,
    private readonly events: OrderEventsService,
    private readonly slots: SlotSource,
    private readonly tuning: CheckoutTuning,
    private readonly clock: () => Date = () => new Date(),
    private readonly admission?: { admit: () => Promise<void> },
  ) {}

  /**
   * Accept a checkout. The caller is authenticated before this runs. The same user, key and body
   * return the existing order; the same key with a different body is a 409. The order, its saga
   * and the first command are created in one transaction (planning.md section 5).
   */
  async create(
    userId: string,
    idempotencyKey: string,
    request: CheckoutRequest,
    requestId: string,
  ): Promise<CheckoutResult> {
    let prepared;
    try {
      prepared = prepareCheckout(request);
    } catch (err) {
      if (err instanceof CartError) throw AppError.validation(err.message, { reason: err.code });
      throw err;
    }

    const existing = await this.orders.findByUserKey(userId, idempotencyKey);
    if (existing) return this.replay(existing, prepared.requestHash);

    // Refuse new work while earlier commands cannot be sent (broker down, relay behind).
    await this.admission?.admit();

    const now = this.clock();
    const slot = await this.lookUpSlot(request, requestId);
    const deadline = new Date(
      Math.min(
        now.getTime() + this.tuning.checkoutDeadlineMs,
        new Date(slot.bookingClosesAt).getTime(),
      ),
    );
    if (deadline.getTime() - now.getTime() < this.tuning.checkoutMinRemainingMs) {
      throw new AppError('CONFLICT', 'This pickup window closes too soon to complete a checkout', {
        reason: 'SLOT_TOO_SOON',
      });
    }

    try {
      const order = await runInTransaction(async (session) => {
        const created = await this.orders.insert(
          {
            userId,
            outletId: request.outletId,
            slotId: request.slotId,
            serviceDate: slot.serviceDate,
            slotStartsAt: new Date(slot.startsAt),
            slotEndsAt: new Date(slot.endsAt),
            items: prepared.items,
            paymentMethod: request.paymentMethod,
            idempotencyKey,
            requestHash: prepared.requestHash,
          },
          now,
          session,
        );
        const saga = await this.sagas.insert(
          {
            orderId: created._id.toString(),
            view: newCheckoutSaga(request.paymentMethod === 'ONLINE'),
            deadline,
            nextAttemptAt: new Date(now.getTime() + this.tuning.sagaStepTimeoutMs),
          },
          session,
        );
        await this.events.command('slot.reserve', created, saga, session);
        return created;
      });
      return { order, created: true };
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      // Another request with this key committed first; answer with its order.
      const winner = await this.orders.findByUserKey(userId, idempotencyKey);
      if (!winner) throw err;
      return this.replay(winner, prepared.requestHash);
    }
  }

  private replay(existing: OrderRecord, requestHash: string): CheckoutResult {
    if (existing.requestHash !== requestHash) throw idempotencyConflict();
    return { order: existing, created: false };
  }

  /** Authoritative-enough read to fail fast and size the deadline; reservation re-checks it all. */
  private async lookUpSlot(request: CheckoutRequest, requestId: string) {
    let slot;
    try {
      slot = await this.slots.getSlot(request.slotId, requestId);
    } catch {
      throw AppError.unavailable('Cannot check the pickup window right now, try again');
    }
    if (!slot) throw AppError.notFound('Pickup window not found');
    if (slot.outletId !== request.outletId) {
      throw AppError.validation('That pickup window belongs to a different outlet');
    }
    if (!slot.bookable) {
      throw new AppError('CONFLICT', 'That pickup window is not available', {
        reason: slot.unavailableReason ?? 'SLOT_UNAVAILABLE',
      });
    }
    return slot;
  }

  /**
   * Cancel a placed order. The compare-and-set from PLACED to CANCEL_PENDING is what makes this
   * safe against the kitchen accepting the order at the same moment: exactly one of the two wins.
   * The order is CANCELLED only after both releases are acknowledged. Repeating a cancel that is
   * already under way is answered, not rejected.
   */
  async cancel(userId: string, orderId: string): Promise<OrderRecord> {
    return runInTransaction(async (session) => {
      const order = await this.orders.findById(orderId, session);
      if (!order || order.userId !== userId) throw AppError.notFound('Order not found');
      if (order.status === 'CANCEL_PENDING' || order.status === 'CANCELLED') return order;
      if (order.status !== 'PLACED') {
        throw new AppError('CONFLICT', 'This order can no longer be cancelled', {
          reason: 'ORDER_NOT_CANCELLABLE',
          status: order.status,
        });
      }
      const now = this.clock();
      const pending = await this.orders.transition(
        orderId,
        'PLACED',
        { status: 'CANCEL_PENDING', note: 'Cancelled by the student' },
        now,
        session,
      );
      if (!pending) {
        throw new AppError('CONFLICT', 'This order can no longer be cancelled', {
          reason: 'ORDER_NOT_CANCELLABLE',
        });
      }
      const saga = await this.sagas.insert(
        {
          orderId,
          view: newCancelSaga(),
          deadline: now,
          nextAttemptAt: new Date(now.getTime() + this.tuning.sagaStepTimeoutMs),
        },
        session,
      );
      await this.events.command('slot.release', pending, saga, session);
      await this.events.command('inventory.release', pending, saga, session);
      // A paid online order gets its money back; the refund is tracked on the order separately.
      if (pending.paymentMethod === 'ONLINE' && pending.paymentStatus === 'CAPTURED') {
        const refunding = await this.orders.setPaymentStatus(orderId, 'REFUND_PENDING', session);
        await this.events.command('payment.refund', refunding ?? pending, saga, session);
      }
      return pending;
    });
  }
}
