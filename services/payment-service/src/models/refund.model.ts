import { Schema, model, type Types } from 'mongoose';

export const REFUND_STATES = ['PENDING', 'PROCESSED', 'FAILED', 'NEEDS_REVIEW'] as const;
export type RefundState = (typeof REFUND_STATES)[number];

/**
 * Money going back to a customer (planning.md section 4, `payments.refunds`). `refundKey` is unique
 * per captured payment, so asking twice never refunds twice; it is also the provider idempotency
 * key and the receipt used to find the refund again after an ambiguous answer.
 */
export interface RefundRecord {
  _id: Types.ObjectId;
  orderId: string;
  attemptId: string;
  providerPaymentId: string;
  amountPaise: number;
  refundKey: string;
  reason: string;
  /** False for an extra payment the order never needed; the order is not told about those. */
  orderVisible: boolean;
  state: RefundState;
  providerRefundId: string | null;
  /** Provider refund calls started; above zero means an earlier call may have gone through. */
  providerCalls: number;
  nextAttemptAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const refundSchema = new Schema<RefundRecord>(
  {
    orderId: { type: String, required: true },
    attemptId: { type: String, required: true },
    providerPaymentId: { type: String, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    refundKey: { type: String, required: true },
    reason: { type: String, required: true },
    orderVisible: { type: Boolean, required: true },
    state: { type: String, required: true, enum: REFUND_STATES },
    providerRefundId: { type: String, default: null },
    providerCalls: { type: Number, required: true, default: 0, min: 0 },
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

refundSchema.index({ refundKey: 1 }, { unique: true, name: 'refund_key_unique' });
refundSchema.index({ orderId: 1 }, { name: 'order' });
refundSchema.index(
  { providerRefundId: 1 },
  {
    name: 'provider_refund',
    partialFilterExpression: { providerRefundId: { $type: 'string' } },
  },
);
refundSchema.index({ state: 1, nextAttemptAt: 1 }, { name: 'state_next_attempt' });

export const RefundModel = model<RefundRecord>('PaymentRefund', refundSchema, 'refunds');
