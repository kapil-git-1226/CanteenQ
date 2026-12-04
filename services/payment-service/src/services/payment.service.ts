import type { PaymentDto } from '@canteenq/contracts';
import { AppError, runInTransaction } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import { metrics } from '@canteenq/messaging';
import type { ClientSession } from 'mongoose';
import type { WebhookEvent } from '../domain/webhook.js';
import { AttemptModel, type AttemptRecord } from '../models/attempt.model.js';
import { RefundModel, type RefundRecord } from '../models/refund.model.js';
import { WebhookModel } from '../models/webhook.model.js';
import {
  ProviderRejectedError,
  type PaymentProvider,
  type ProviderRefund,
} from '../providers/types.js';
import type { PaymentEventsService } from './events.service.js';
import type { OrderCheckoutSource } from './order-client.js';

export interface PaymentTuning {
  /** Gap between two provider polls of the same open attempt. */
  pollGapMs: number;
  /** A payment can still be reported this long after the checkout deadline. */
  lateGraceMs: number;
  /** Provider calls that got no answer are retried this many times, then flagged for review. */
  maxProviderCalls: number;
  /** How long a worker owns a due record before another may pick it up. */
  leaseMs: number;
}

export interface InitiatePayload {
  orderId: string;
  userId: string;
  outletId: string;
  amountPaise: number;
  expiresAt: string;
}

export type CaptureOutcome = 'APPLIED' | 'DUPLICATE' | 'UNKNOWN_ORDER' | 'AMOUNT_MISMATCH';
export type WebhookOutcome = 'PROCESSED' | 'DUPLICATE' | 'IGNORED' | 'REJECTED';

/** Settled records are never due again. */
const NEVER = new Date('9999-01-01T00:00:00.000Z');
const backoffMs = (calls: number): number => Math.min(60_000, 1_000 * 2 ** Math.max(0, calls - 1));
const isDuplicateKey = (e: unknown): boolean => (e as { code?: number } | null)?.code === 11000;

/**
 * Collects and returns customers' money (planning.md sections 4 to 6). Three rules shape it:
 *  - A provider call never runs inside a database transaction. The intent is saved first, the call
 *    is made, and the result is saved in a second transaction together with its outbox event.
 *  - A call that got no answer is not repeated blindly. The provider is asked what it has (by
 *    receipt or by payment) and only then is the call made again; after bounded tries the record
 *    is flagged for a person.
 *  - Money is believed only from the provider: a verified webhook or the provider's own answer,
 *    with the amount and currency checked against the attempt.
 */
export class PaymentService {
  constructor(
    private readonly provider: PaymentProvider,
    private readonly events: PaymentEventsService,
    private readonly orders: OrderCheckoutSource,
    private readonly tuning: PaymentTuning,
    private readonly logger: Logger,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  // ---------------------------------------------------------------- commands from the order saga

  /**
   * Handle `payment.initiate`. Idempotent per order: a repeat (the saga re-sends it until it
   * hears back) is answered with the attempt's current state instead of starting another.
   */
  async initiate(p: InitiatePayload, session: ClientSession): Promise<void> {
    const latest = await AttemptModel.findOne({ orderId: p.orderId })
      .sort({ attemptNo: -1 })
      .session(session)
      .lean<AttemptRecord>()
      .exec();
    if (latest) {
      await this.republish(latest, session);
      return;
    }
    await this.insertAttempt(p, 1, new Date(p.expiresAt), session);
  }

  private async insertAttempt(
    p: InitiatePayload,
    attemptNo: number,
    expiresAt: Date,
    session: ClientSession,
  ): Promise<void> {
    const now = this.clock();
    await AttemptModel.create(
      [
        {
          orderId: p.orderId,
          attemptNo,
          userId: p.userId,
          outletId: p.outletId,
          amountPaise: p.amountPaise,
          currency: 'INR',
          receipt: `${p.orderId}-${attemptNo}`,
          providerOrderId: null,
          providerPaymentId: null,
          state: 'CREATING',
          failureReason: null,
          expiresAt,
          pollUntil: new Date(expiresAt.getTime() + this.tuning.lateGraceMs),
          providerCalls: 0,
          nextAttemptAt: now,
          lastError: null,
          reviewReason: null,
          version: 1,
        },
      ],
      { session },
    );
  }

  private async republish(a: AttemptRecord, session: ClientSession): Promise<void> {
    if (a.state === 'CREATED') await this.events.initiated(a, session);
    else if (a.state === 'CAPTURED') await this.events.captured(a, session);
    else if (a.state === 'FAILED') {
      await this.events.failed(a, a.failureReason ?? 'PAYMENT_FAILED', 'Payment failed', session);
    } else if (a.state === 'UNKNOWN') {
      await this.events.unknown(a, a.reviewReason ?? 'Payment outcome unknown', session);
    }
    // CREATING: the answer is sent when the provider order exists.
  }

  /** Handle `payment.refund`: refund the order's captured payment, once. */
  async requestRefund(orderId: string, reason: string, session: ClientSession): Promise<void> {
    const paid = await AttemptModel.findOne({ orderId, state: 'CAPTURED' })
      .sort({ attemptNo: 1 })
      .session(session)
      .lean<AttemptRecord>()
      .exec();
    if (!paid?.providerPaymentId) return; // nothing was captured, so there is nothing to give back
    const existing = await RefundModel.findOne({
      refundKey: this.refundKey(paid.providerPaymentId),
    })
      .session(session)
      .lean<RefundRecord>()
      .exec();
    if (existing) {
      // The order may have missed the outcome: say it again. Anything unfinished keeps working.
      if (existing.state === 'PROCESSED') await this.events.refunded(existing, session);
      return;
    }
    await this.queueRefund(paid, paid.providerPaymentId, reason, true, session);
  }

  private refundKey(providerPaymentId: string): string {
    return `rf_${providerPaymentId}`;
  }

  private async queueRefund(
    a: AttemptRecord,
    providerPaymentId: string,
    reason: string,
    orderVisible: boolean,
    session: ClientSession,
  ): Promise<void> {
    const key = this.refundKey(providerPaymentId);
    const exists = await RefundModel.exists({ refundKey: key }).session(session);
    if (exists) return;
    await RefundModel.create(
      [
        {
          orderId: a.orderId,
          attemptId: a._id.toString(),
          providerPaymentId,
          amountPaise: a.amountPaise,
          refundKey: key,
          reason,
          orderVisible,
          state: 'PENDING',
          providerRefundId: null,
          providerCalls: 0,
          nextAttemptAt: this.clock(),
          lastError: null,
        },
      ],
      { session },
    );
  }

  // ---------------------------------------------------------------- provider calls (no transaction)

  /** Create the provider's order for an attempt that has none yet. Safe to call repeatedly. */
  async progressAttempt(attemptId: string): Promise<void> {
    const a = await AttemptModel.findById(attemptId).lean<AttemptRecord>().exec();
    if (a?.state !== 'CREATING') return;
    const now = this.clock();
    if (now.getTime() >= a.expiresAt.getTime()) {
      await this.failAttempt(
        a._id.toString(),
        ['CREATING'],
        'CHECKOUT_EXPIRED',
        'Checkout expired',
      );
      return;
    }
    // Record that a call is about to happen. If we crash during it, `providerCalls > 0` tells the
    // next pass to look the provider up first instead of creating a second order.
    const before = await AttemptModel.findOneAndUpdate(
      { _id: a._id, state: 'CREATING', providerCalls: a.providerCalls },
      {
        $inc: { providerCalls: 1 },
        $set: { nextAttemptAt: new Date(now.getTime() + backoffMs(a.providerCalls + 1)) },
      },
      { returnDocument: 'before' },
    )
      .lean<AttemptRecord>()
      .exec();
    if (!before) return; // another worker has it
    try {
      let providerOrderId: string | undefined;
      if (before.providerCalls > 0) {
        providerOrderId = (await this.provider.findOrderByReceipt(a.receipt))?.providerOrderId;
      }
      if (!providerOrderId) {
        const created = await this.provider.createOrder({
          receipt: a.receipt,
          amountPaise: a.amountPaise,
          currency: 'INR',
          notes: { orderId: a.orderId, attemptNo: String(a.attemptNo) },
        });
        providerOrderId = created.providerOrderId;
      }
      await this.markCreated(a._id.toString(), providerOrderId);
    } catch (err) {
      if (err instanceof ProviderRejectedError) {
        await this.failAttempt(a._id.toString(), ['CREATING'], 'PROVIDER_REJECTED', err.message);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        { attemptId, calls: before.providerCalls + 1 },
        'provider create unanswered',
      );
      if (before.providerCalls + 1 >= this.tuning.maxProviderCalls) {
        await this.markUnknown(a._id.toString(), 'Provider never answered; needs review');
      } else {
        await AttemptModel.updateOne(
          { _id: a._id, state: 'CREATING' },
          { $set: { lastError: message.slice(0, 200) } },
        );
      }
    }
  }

  private markCreated(attemptId: string, providerOrderId: string): Promise<void> {
    return runInTransaction(async (session) => {
      const updated = await AttemptModel.findOneAndUpdate(
        { _id: attemptId, state: 'CREATING' },
        {
          $set: {
            state: 'CREATED',
            providerOrderId,
            lastError: null,
            nextAttemptAt: new Date(this.clock().getTime() + this.tuning.pollGapMs),
          },
          $inc: { version: 1 },
        },
        { returnDocument: 'after', session },
      )
        .lean<AttemptRecord>()
        .exec();
      if (updated) await this.events.initiated(updated, session);
    });
  }

  private failAttempt(
    attemptId: string,
    from: AttemptRecord['state'][],
    reason: string,
    message: string,
    providerOrderId?: string,
  ): Promise<void> {
    return runInTransaction(async (session) => {
      const updated = await AttemptModel.findOneAndUpdate(
        {
          _id: attemptId,
          state: { $in: from },
          ...(providerOrderId ? { providerOrderId } : {}),
        },
        {
          $set: { state: 'FAILED', failureReason: reason, lastError: message.slice(0, 200) },
          $inc: { version: 1 },
        },
        { returnDocument: 'after', session },
      )
        .lean<AttemptRecord>()
        .exec();
      if (updated) await this.events.failed(updated, reason, message, session);
    });
  }

  private markUnknown(attemptId: string, message: string): Promise<void> {
    return runInTransaction(async (session) => {
      const updated = await AttemptModel.findOneAndUpdate(
        { _id: attemptId, state: { $in: ['CREATING', 'CREATED'] } },
        { $set: { state: 'UNKNOWN', reviewReason: message }, $inc: { version: 1 } },
        { returnDocument: 'after', session },
      )
        .lean<AttemptRecord>()
        .exec();
      if (updated) await this.events.unknown(updated, message, session);
    });
  }

  /**
   * Ask the provider what happened to an open attempt. This is how a customer who paid is found
   * even when no webhook arrives (or no tunnel exists), and how an authorized payment is captured.
   */
  async syncAttempt(attemptId: string): Promise<void> {
    const a = await AttemptModel.findById(attemptId).lean<AttemptRecord>().exec();
    if (!a?.providerOrderId) return;
    if (a.state === 'CAPTURED' || a.state === 'CREATING') return;
    const next = (): Promise<unknown> =>
      AttemptModel.updateOne(
        { _id: a._id, state: { $ne: 'CAPTURED' } },
        { $set: { nextAttemptAt: new Date(this.clock().getTime() + this.tuning.pollGapMs) } },
      );
    let payments;
    try {
      payments = await this.provider.listOrderPayments(a.providerOrderId);
    } catch (err) {
      this.logger.warn({ attemptId, err: String(err) }, 'provider payment lookup failed');
      await next();
      return;
    }
    const captured = payments.find((p) => p.status === 'captured');
    if (captured) {
      await runInTransaction((session) =>
        this.applyCaptured(
          {
            providerOrderId: a.providerOrderId!,
            providerPaymentId: captured.id,
            amountPaise: captured.amountPaise,
            currency: captured.currency,
          },
          session,
        ),
      );
      return;
    }
    const authorized = payments.find((p) => p.status === 'authorized');
    if (authorized && authorized.amountPaise === a.amountPaise) {
      try {
        await this.provider.capturePayment(authorized.id, a.amountPaise, 'INR');
      } catch (err) {
        this.logger.warn({ attemptId, err: String(err) }, 'provider capture failed');
      }
    } else if (a.state === 'CREATED' && payments.some((p) => p.status === 'failed')) {
      const failed = payments.find((p) => p.status === 'failed');
      await this.failAttempt(
        a._id.toString(),
        ['CREATED'],
        'PAYMENT_FAILED',
        failed?.failureDescription ?? 'Payment failed',
        a.providerOrderId,
      );
    }
    await next();
  }

  /** Make or settle the provider refund. A refund call with no answer is looked up, not repeated. */
  async progressRefund(refundId: string): Promise<void> {
    const r = await RefundModel.findById(refundId).lean<RefundRecord>().exec();
    if (r?.state !== 'PENDING') return;
    const now = this.clock();
    const waitingOnProvider = r.providerRefundId !== null;
    const before = await RefundModel.findOneAndUpdate(
      { _id: r._id, state: 'PENDING', providerCalls: r.providerCalls },
      {
        // A refund the provider already holds is only being polled: that is not a retry.
        ...(waitingOnProvider ? {} : { $inc: { providerCalls: 1 } }),
        $set: {
          nextAttemptAt: new Date(
            now.getTime() +
              (waitingOnProvider ? this.tuning.pollGapMs : backoffMs(r.providerCalls + 1)),
          ),
        },
      },
      { returnDocument: 'before' },
    )
      .lean<RefundRecord>()
      .exec();
    if (!before) return;
    try {
      let result: ProviderRefund | null = null;
      if (waitingOnProvider || before.providerCalls > 0) {
        result = await this.provider.findRefund(r.providerPaymentId, r.refundKey);
      }
      result ??= await this.provider.createRefund({
        paymentId: r.providerPaymentId,
        amountPaise: r.amountPaise,
        idempotencyKey: r.refundKey,
        receipt: r.refundKey,
      });
      await this.recordRefund(r._id.toString(), result);
    } catch (err) {
      if (err instanceof ProviderRejectedError) {
        await this.settleRefund(r._id.toString(), 'FAILED', err.code, err.message);
        return;
      }
      this.logger.warn({ refundId, err: String(err) }, 'provider refund unanswered');
      if (!waitingOnProvider && before.providerCalls + 1 >= this.tuning.maxProviderCalls) {
        await this.settleRefund(
          r._id.toString(),
          'NEEDS_REVIEW',
          'NEEDS_REVIEW',
          'Provider never confirmed the refund; check it by hand',
        );
      } else {
        await RefundModel.updateOne(
          { _id: r._id, state: 'PENDING' },
          { $set: { lastError: String(err).slice(0, 200) } },
        );
      }
    }
  }

  private async recordRefund(refundId: string, result: ProviderRefund): Promise<void> {
    if (result.status === 'pending') {
      await RefundModel.updateOne(
        { _id: refundId, state: 'PENDING' },
        { $set: { providerRefundId: result.id } },
      );
      return;
    }
    await this.settleRefund(
      refundId,
      result.status === 'processed' ? 'PROCESSED' : 'FAILED',
      'PROVIDER_FAILED',
      'The provider could not complete the refund',
      result.id,
    );
  }

  private settleRefund(
    refundId: string,
    state: 'PROCESSED' | 'FAILED' | 'NEEDS_REVIEW',
    reasonCode: string,
    message: string,
    providerRefundId?: string,
  ): Promise<void> {
    return runInTransaction(async (session) => {
      const updated = await RefundModel.findOneAndUpdate(
        { _id: refundId, state: 'PENDING' },
        {
          $set: {
            state,
            lastError: state === 'PROCESSED' ? null : message.slice(0, 200),
            ...(providerRefundId ? { providerRefundId } : {}),
          },
        },
        { returnDocument: 'after', session },
      )
        .lean<RefundRecord>()
        .exec();
      if (!updated?.orderVisible) return;
      if (state === 'PROCESSED') await this.events.refunded(updated, session);
      else await this.events.refundFailed(updated, reasonCode, message, session);
    });
  }

  // ---------------------------------------------------------------- facts from the provider

  /**
   * A payment the provider says is captured. Runs inside the caller's transaction so a webhook
   * record and its effect commit together. Checks the amount and currency against the attempt.
   */
  async applyCaptured(
    i: {
      providerOrderId: string;
      providerPaymentId: string;
      amountPaise: number;
      currency: string;
    },
    session: ClientSession,
  ): Promise<CaptureOutcome> {
    const a = await AttemptModel.findOne({ providerOrderId: i.providerOrderId })
      .session(session)
      .lean<AttemptRecord>()
      .exec();
    if (!a) return 'UNKNOWN_ORDER';
    if (i.amountPaise !== a.amountPaise || i.currency !== a.currency) {
      await AttemptModel.updateOne(
        { _id: a._id, reviewReason: null },
        { $set: { reviewReason: 'AMOUNT_MISMATCH' } },
        { session },
      );
      return 'AMOUNT_MISMATCH';
    }
    if (a.state === 'CAPTURED' && a.providerPaymentId === i.providerPaymentId) return 'DUPLICATE';
    const other = await AttemptModel.findOne({
      orderId: a.orderId,
      state: 'CAPTURED',
      _id: { $ne: a._id },
    })
      .session(session)
      .lean<AttemptRecord>()
      .exec();
    if (a.state === 'CAPTURED' || other) {
      // The customer paid twice. The first payment stands; this extra one goes back.
      await this.queueRefund(a, i.providerPaymentId, 'DUPLICATE_PAYMENT', false, session);
      return 'APPLIED';
    }
    const updated = await AttemptModel.findOneAndUpdate(
      { _id: a._id, state: { $in: ['CREATED', 'FAILED', 'UNKNOWN'] } },
      {
        $set: {
          state: 'CAPTURED',
          providerPaymentId: i.providerPaymentId,
          failureReason: null,
          nextAttemptAt: NEVER,
        },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', session },
    )
      .lean<AttemptRecord>()
      .exec();
    if (!updated) return 'DUPLICATE';
    await this.events.captured(updated, session);
    return 'APPLIED';
  }

  /** A failed payment on an open attempt. The attempt may still be paid later on the same order. */
  private async applyFailed(
    i: { providerOrderId: string; failureDescription: string | null },
    session: ClientSession,
  ): Promise<void> {
    const updated = await AttemptModel.findOneAndUpdate(
      { providerOrderId: i.providerOrderId, state: 'CREATED' },
      {
        $set: { state: 'FAILED', failureReason: 'PAYMENT_FAILED' },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', session },
    )
      .lean<AttemptRecord>()
      .exec();
    if (updated) {
      await this.events.failed(
        updated,
        'PAYMENT_FAILED',
        i.failureDescription ?? 'Payment failed',
        session,
      );
    }
  }

  /**
   * Take in one verified webhook. The webhook record, the state change and the outbox event commit
   * together; a second delivery of the same event id changes nothing.
   */
  async handleWebhook(event: WebhookEvent, payloadHash: string): Promise<WebhookOutcome> {
    if (await WebhookModel.exists({ providerEventId: event.eventId })) {
      metrics.inc('payment_webhooks_total', { outcome: 'duplicate' });
      return 'DUPLICATE';
    }
    try {
      const outcome = await runInTransaction(async (session): Promise<WebhookOutcome> => {
        let status: 'PROCESSED' | 'IGNORED' | 'REJECTED' = 'PROCESSED';
        let note: string | null = null;
        if (event.kind === 'payment.captured') {
          if (!event.providerOrderId) {
            status = 'IGNORED';
            note = 'no provider order';
          } else {
            const r = await this.applyCaptured(
              {
                providerOrderId: event.providerOrderId,
                providerPaymentId: event.providerPaymentId,
                amountPaise: event.amountPaise,
                currency: event.currency,
              },
              session,
            );
            if (r === 'UNKNOWN_ORDER' || r === 'DUPLICATE') {
              status = 'IGNORED';
              note = r;
            } else if (r === 'AMOUNT_MISMATCH') {
              status = 'REJECTED';
              note = r;
            }
          }
        } else if (event.kind === 'payment.failed') {
          if (event.providerOrderId) {
            await this.applyFailed(
              {
                providerOrderId: event.providerOrderId,
                failureDescription: event.failureDescription,
              },
              session,
            );
          } else status = 'IGNORED';
        } else if (event.kind === 'payment.authorized') {
          // Nudge the poller to capture it; the capture itself is a provider call.
          if (event.providerOrderId) {
            await AttemptModel.updateOne(
              { providerOrderId: event.providerOrderId, state: { $ne: 'CAPTURED' } },
              { $set: { nextAttemptAt: this.clock() } },
              { session },
            );
          }
          status = 'IGNORED';
          note = 'authorized; capture is polled';
        } else if (event.kind === 'refund.processed' || event.kind === 'refund.failed') {
          const refund = await RefundModel.findOne({
            providerPaymentId: event.providerPaymentId,
            state: 'PENDING',
          })
            .session(session)
            .lean<RefundRecord>()
            .exec();
          if (refund) {
            const done = event.kind === 'refund.processed';
            const updated = await RefundModel.findOneAndUpdate(
              { _id: refund._id, state: 'PENDING' },
              {
                $set: {
                  state: done ? 'PROCESSED' : 'FAILED',
                  providerRefundId: event.providerRefundId,
                  lastError: done ? null : 'provider reported the refund failed',
                },
              },
              { returnDocument: 'after', session },
            )
              .lean<RefundRecord>()
              .exec();
            if (updated?.orderVisible) {
              if (done) await this.events.refunded(updated, session);
              else {
                await this.events.refundFailed(
                  updated,
                  'PROVIDER_FAILED',
                  'The provider could not complete the refund',
                  session,
                );
              }
            }
          } else status = 'IGNORED';
        } else {
          status = 'IGNORED';
          note = event.kind === 'ignored' ? event.event : event.kind;
        }
        await WebhookModel.create(
          [
            {
              providerEventId: event.eventId,
              payloadHash,
              event: event.kind === 'ignored' ? event.event : event.kind,
              providerOrderId: 'providerOrderId' in event ? event.providerOrderId : null,
              providerPaymentId: 'providerPaymentId' in event ? event.providerPaymentId : null,
              amountPaise: 'amountPaise' in event ? event.amountPaise : null,
              status,
              note,
              receivedAt: this.clock(),
            },
          ],
          { session },
        );
        return status;
      });
      metrics.inc('payment_webhooks_total', { outcome: outcome.toLowerCase() });
      return outcome;
    } catch (err) {
      if (isDuplicateKey(err) && (await WebhookModel.exists({ providerEventId: event.eventId }))) {
        metrics.inc('payment_webhooks_total', { outcome: 'duplicate' });
        return 'DUPLICATE';
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------- reads and retries for customers

  async view(orderId: string, who: { sub: string; role: string }): Promise<PaymentDto> {
    const a = await AttemptModel.findOne({ orderId })
      .sort({ attemptNo: -1 })
      .lean<AttemptRecord>()
      .exec();
    // The same answer for "no such order" and "not yours": no probing of other customers' orders.
    if (!a || (who.role !== 'admin' && a.userId !== who.sub)) {
      throw AppError.notFound('Payment not found');
    }
    const refunds = await RefundModel.find({ orderId, orderVisible: true })
      .select({ state: 1 })
      .lean<Array<Pick<RefundRecord, 'state'>>>()
      .exec();
    const has = (s: RefundRecord['state']) => refunds.some((r) => r.state === s);
    const refundState = has('NEEDS_REVIEW')
      ? 'NEEDS_REVIEW'
      : has('FAILED')
        ? 'FAILED'
        : has('PENDING')
          ? 'PENDING'
          : has('PROCESSED')
            ? 'REFUNDED'
            : 'NONE';
    return {
      orderId,
      attemptNo: a.attemptNo,
      state: a.state,
      provider: this.provider.name,
      keyId: this.provider.publicKeyId,
      providerOrderId: a.providerOrderId,
      amountPaise: a.amountPaise,
      currency: 'INR',
      failureReason: a.failureReason,
      canRetry: a.state === 'FAILED' && this.clock().getTime() < a.expiresAt.getTime(),
      refundState,
    };
  }

  /**
   * Start a new attempt after a failed one. Allowed only while the order is still waiting for
   * payment with time left, and never while an earlier attempt is in doubt or already paid.
   */
  async retry(orderId: string, userId: string): Promise<void> {
    const latest = await AttemptModel.findOne({ orderId })
      .sort({ attemptNo: -1 })
      .lean<AttemptRecord>()
      .exec();
    if (latest?.userId !== userId) throw AppError.notFound('Payment not found');
    if (latest.state !== 'FAILED') {
      throw new AppError('CONFLICT', 'This payment cannot be retried right now', {
        reason: 'PAYMENT_NOT_RETRYABLE',
        state: latest.state,
      });
    }
    let order;
    try {
      order = await this.orders.get(orderId);
    } catch {
      throw AppError.unavailable('Cannot check the order right now, try again');
    }
    const now = this.clock().getTime();
    if (
      order?.userId !== userId ||
      !order.awaitingPayment ||
      !order.deadline ||
      new Date(order.deadline).getTime() - now < 60_000
    ) {
      throw new AppError('CONFLICT', 'This order is no longer waiting for payment', {
        reason: 'ORDER_NOT_AWAITING_PAYMENT',
      });
    }
    const amountPaise = order.totalPaise ?? latest.amountPaise;
    const created = await runInTransaction(async (session) => {
      const again = await AttemptModel.findOne({ orderId })
        .sort({ attemptNo: -1 })
        .session(session)
        .lean<AttemptRecord>()
        .exec();
      if (again?.attemptNo !== latest.attemptNo || again.state !== 'FAILED') return null;
      await this.insertAttempt(
        { orderId, userId, outletId: latest.outletId, amountPaise, expiresAt: order.deadline! },
        latest.attemptNo + 1,
        new Date(order.deadline!),
        session,
      );
      return latest.attemptNo + 1;
    }).catch((err: unknown) => {
      if (isDuplicateKey(err)) return null; // a concurrent retry won
      throw err;
    });
    if (created === null) {
      throw new AppError('CONFLICT', 'A new payment attempt is already under way', {
        reason: 'PAYMENT_NOT_RETRYABLE',
      });
    }
    const fresh = await AttemptModel.findOne({ orderId, attemptNo: created })
      .select({ _id: 1 })
      .lean<{ _id: AttemptRecord['_id'] }>()
      .exec();
    if (fresh) await this.progressAttempt(fresh._id.toString());
  }

  // ---------------------------------------------------------------- snapshots for analytics

  /**
   * One page of captured payments with what has been refunded, in id order, for rebuilding the
   * analytics projection. `version` rises with every state change, so a rebuild never replaces a
   * newer fact with an older one.
   */
  async listSnapshotPage(
    after: string | null,
    limit: number,
  ): Promise<
    Array<{
      id: string;
      orderId: string;
      outletId: string;
      attemptId: string;
      capturedPaise: number;
      refundedPaise: number;
    }>
  > {
    const attempts = await AttemptModel.find({
      state: 'CAPTURED',
      ...(after ? { _id: { $gt: after } } : {}),
    })
      .sort({ _id: 1 })
      .limit(limit)
      .lean<AttemptRecord[]>()
      .exec();
    const refunds = await RefundModel.find({
      orderId: { $in: attempts.map((a) => a.orderId) },
      orderVisible: true,
      state: 'PROCESSED',
    })
      .select({ orderId: 1, amountPaise: 1 })
      .lean<Array<Pick<RefundRecord, 'orderId' | 'amountPaise'>>>()
      .exec();
    const refunded = new Map<string, number>();
    for (const r of refunds)
      refunded.set(r.orderId, (refunded.get(r.orderId) ?? 0) + r.amountPaise);
    return attempts.map((a) => ({
      id: a._id.toString(),
      orderId: a.orderId,
      outletId: a.outletId,
      attemptId: a._id.toString(),
      capturedPaise: a.amountPaise,
      refundedPaise: refunded.get(a.orderId) ?? 0,
    }));
  }

  // ---------------------------------------------------------------- reconciliation

  /**
   * One pass over everything that is due: provider orders still to create, open attempts to ask
   * the provider about, and refunds to make or settle. Each record is claimed by pushing its
   * `nextAttemptAt` forward, so two instances never work the same record at once.
   */
  async reconcileOnce(
    batch: number,
  ): Promise<{ attempts: number; synced: number; refunds: number }> {
    const done = { attempts: 0, synced: 0, refunds: 0 };
    for (let n = 0; n < batch; n += 1) {
      const now = this.clock();
      const lease = new Date(now.getTime() + this.tuning.leaseMs);
      const creating = await AttemptModel.findOneAndUpdate(
        { state: 'CREATING', nextAttemptAt: { $lte: now } },
        { $set: { nextAttemptAt: lease } },
        { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
      )
        .lean<AttemptRecord>()
        .exec();
      if (creating) {
        await this.progressAttempt(creating._id.toString());
        done.attempts += 1;
        continue;
      }
      const open = await AttemptModel.findOneAndUpdate(
        {
          state: { $in: ['CREATED', 'FAILED', 'UNKNOWN'] },
          providerOrderId: { $type: 'string' },
          nextAttemptAt: { $lte: now },
          pollUntil: { $gt: now },
        },
        { $set: { nextAttemptAt: lease } },
        { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
      )
        .lean<AttemptRecord>()
        .exec();
      if (open) {
        await this.syncAttempt(open._id.toString());
        done.synced += 1;
        continue;
      }
      const refund = await RefundModel.findOneAndUpdate(
        { state: 'PENDING', nextAttemptAt: { $lte: now } },
        { $set: { nextAttemptAt: lease } },
        { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
      )
        .lean<RefundRecord>()
        .exec();
      if (refund) {
        await this.progressRefund(refund._id.toString());
        done.refunds += 1;
        continue;
      }
      break;
    }
    return done;
  }

  /** What an operator should see: attempts and refunds that need a person. */
  async reviewCounts(): Promise<{ attemptsInDoubt: number; refundsNeedingReview: number }> {
    const [attemptsInDoubt, refundsNeedingReview] = await Promise.all([
      AttemptModel.countDocuments({ $or: [{ state: 'UNKNOWN' }, { reviewReason: { $ne: null } }] }),
      RefundModel.countDocuments({ state: { $in: ['NEEDS_REVIEW', 'FAILED'] } }),
    ]);
    return { attemptsInDoubt, refundsNeedingReview };
  }
}
