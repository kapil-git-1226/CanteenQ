import type { OrderFailureReason } from '@canteenq/contracts';
import { Schema, model, type Types } from 'mongoose';
import type { SagaFlags, SagaKind, SagaState, SagaStep } from '../domain/saga.js';

/**
 * Durable orchestration state of one order's checkout (or cancellation). It survives restarts:
 * the recovery worker resumes any saga whose `nextAttemptAt` is due.
 */
export interface SagaRecord {
  _id: Types.ObjectId;
  orderId: string;
  kind: SagaKind;
  state: SagaState;
  step: SagaStep;
  flags: SagaFlags;
  failureReason: OrderFailureReason | null;
  /** The instant the holds expire on their own; also when an unfinished checkout is abandoned. */
  deadline: Date;
  /** Bumped on every state change; the compare-and-set guard against concurrent writers. */
  stepVersion: number;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  leaseUntil: Date | null;
  /** Fencing token: only the latest lease holder may record the outcome of a recovery pass. */
  leaseVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const flagsSchema = new Schema<SagaFlags>(
  {
    slotConfirmed: { type: Boolean, required: true, default: false },
    inventoryConfirmed: { type: Boolean, required: true, default: false },
    slotReleased: { type: Boolean, required: true, default: false },
    inventoryReleased: { type: Boolean, required: true, default: false },
    online: { type: Boolean, default: false },
    paymentCaptured: { type: Boolean, default: false },
  },
  { _id: false },
);

const sagaSchema = new Schema<SagaRecord>(
  {
    orderId: { type: String, required: true },
    kind: { type: String, required: true, enum: ['checkout', 'cancel'] },
    state: {
      type: String,
      required: true,
      enum: ['RUNNING', 'COMPENSATING', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW'],
    },
    step: {
      type: String,
      required: true,
      enum: ['RESERVE_SLOT', 'RESERVE_STOCK', 'PAYMENT', 'CONFIRM', 'RELEASE', 'DONE'],
    },
    flags: { type: flagsSchema, required: true },
    failureReason: { type: String, default: null },
    deadline: { type: Date, required: true },
    stepVersion: { type: Number, required: true, default: 1, min: 1 },
    attempts: { type: Number, required: true, default: 0, min: 0 },
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    leaseVersion: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

sagaSchema.index({ orderId: 1, kind: 1 }, { unique: true, name: 'order_kind_unique' });
sagaSchema.index({ state: 1, nextAttemptAt: 1 }, { name: 'state_next_attempt' });

export const SagaModel = model<SagaRecord>('Saga', sagaSchema, 'sagas');
