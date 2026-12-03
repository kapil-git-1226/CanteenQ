import type { PaymentAttemptState } from '@canteenq/contracts';
import { Schema, model, type Types } from 'mongoose';

/**
 * One try to collect an order's money (planning.md section 4, `payments.attempts`). The intent is
 * written before any provider call, so a crash mid-call leaves a record that says "a call may
 * have happened" and the reconciler looks the provider up instead of blindly calling again.
 */
export interface AttemptRecord {
  _id: Types.ObjectId;
  orderId: string;
  attemptNo: number;
  userId: string;
  outletId: string;
  amountPaise: number;
  currency: 'INR';
  /** Sent to the provider as the order receipt; the key for finding an order after a timeout. */
  receipt: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  state: PaymentAttemptState;
  failureReason: string | null;
  /** The checkout deadline. After it a capture is a late capture and is refunded. */
  expiresAt: Date;
  /** The provider may still report a payment until this instant; polling stops after it. */
  pollUntil: Date;
  /** Provider create calls started so far; above zero means an earlier call may have succeeded. */
  providerCalls: number;
  /** Doubles as the lease: a worker claims a due record by pushing this forward. */
  nextAttemptAt: Date;
  lastError: string | null;
  /** Set when something needs a person: an amount mismatch, or a provider answer never found. */
  reviewReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const attemptSchema = new Schema<AttemptRecord>(
  {
    orderId: { type: String, required: true },
    attemptNo: { type: Number, required: true, min: 1 },
    userId: { type: String, required: true },
    outletId: { type: String, required: true },
    amountPaise: { type: Number, required: true, min: 1 },
    currency: { type: String, required: true, enum: ['INR'] },
    receipt: { type: String, required: true },
    providerOrderId: { type: String, default: null },
    providerPaymentId: { type: String, default: null },
    state: {
      type: String,
      required: true,
      enum: ['CREATING', 'CREATED', 'CAPTURED', 'FAILED', 'UNKNOWN'],
    },
    failureReason: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    pollUntil: { type: Date, required: true },
    providerCalls: { type: Number, required: true, default: 0, min: 0 },
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: null },
    reviewReason: { type: String, default: null },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

attemptSchema.index({ orderId: 1, attemptNo: 1 }, { unique: true, name: 'order_attempt_unique' });
attemptSchema.index(
  { providerOrderId: 1 },
  {
    unique: true,
    name: 'provider_order_unique',
    partialFilterExpression: { providerOrderId: { $type: 'string' } },
  },
);
attemptSchema.index(
  { providerPaymentId: 1 },
  {
    unique: true,
    name: 'provider_payment_unique',
    partialFilterExpression: { providerPaymentId: { $type: 'string' } },
  },
);
attemptSchema.index({ state: 1, nextAttemptAt: 1 }, { name: 'state_next_attempt' });

export const AttemptModel = model<AttemptRecord>('PaymentAttempt', attemptSchema, 'attempts');
