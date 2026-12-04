import { Schema, model, type Types } from 'mongoose';

/**
 * Analytics owns facts, never the source records (planning.md section 4). Every fact carries the
 * version of the owner's record it was built from, so an older or repeated event can never
 * overwrite a newer one. `synthetic` marks the labelled demo history: it is never mixed into a
 * number without saying so.
 */

export interface OrderFactItem {
  menuItemId: string;
  name: string | null;
  pricePaise: number | null;
  qty: number;
}

export interface OrderFact {
  _id: Types.ObjectId;
  orderId: string;
  outletId: string;
  slotId: string;
  serviceDate: string;
  slotStartsAt: Date | null;
  status: string;
  version: number;
  totalPaise: number | null;
  items: OrderFactItem[];
  paymentMethod: 'PAY_AT_COUNTER' | 'ONLINE' | null;
  paymentStatus: string | null;
  createdAt: Date | null;
  placedAt: Date | null;
  acceptedAt: Date | null;
  preparingAt: Date | null;
  readyAt: Date | null;
  pickedUpAt: Date | null;
  noShowAt: Date | null;
  cancelledAt: Date | null;
  failedAt: Date | null;
  /** Recorded arrival of the student. Null means none was recorded: never guessed. */
  checkInAt: Date | null;
  synthetic: boolean;
  appliedAt: Date;
}

const itemSchema = new Schema<OrderFactItem>(
  {
    menuItemId: { type: String, required: true },
    name: { type: String, default: null },
    pricePaise: { type: Number, default: null },
    qty: { type: Number, required: true },
  },
  { _id: false },
);

const date = { type: Date, default: null };

const orderFactSchema = new Schema<OrderFact>(
  {
    orderId: { type: String, required: true },
    outletId: { type: String, required: true },
    slotId: { type: String, required: true },
    serviceDate: { type: String, required: true },
    slotStartsAt: date,
    status: { type: String, required: true },
    version: { type: Number, required: true },
    totalPaise: { type: Number, default: null },
    items: { type: [itemSchema], default: [] },
    paymentMethod: { type: String, default: null },
    paymentStatus: { type: String, default: null },
    createdAt: date,
    placedAt: date,
    acceptedAt: date,
    preparingAt: date,
    readyAt: date,
    pickedUpAt: date,
    noShowAt: date,
    cancelledAt: date,
    failedAt: date,
    checkInAt: date,
    synthetic: { type: Boolean, required: true, default: false },
    appliedAt: { type: Date, required: true },
  },
  { versionKey: false, autoIndex: false },
);

orderFactSchema.index({ orderId: 1 }, { unique: true, name: 'order_unique' });
// The dashboard's workhorse: one outlet, a date range, a status.
orderFactSchema.index({ outletId: 1, serviceDate: 1, status: 1 }, { name: 'outlet_date_status' });
orderFactSchema.index({ serviceDate: 1, synthetic: 1 }, { name: 'date_synthetic' });

export const OrderFactModel = model<OrderFact>('OrderFact', orderFactSchema, 'orderFacts');

export interface SlotFact {
  _id: Types.ObjectId;
  slotId: string;
  outletId: string;
  serviceDate: string;
  capacity: number;
  held: number;
  booked: number;
  status: string;
  version: number;
  synthetic: boolean;
  appliedAt: Date;
}

const slotFactSchema = new Schema<SlotFact>(
  {
    slotId: { type: String, required: true },
    outletId: { type: String, required: true },
    serviceDate: { type: String, required: true },
    capacity: { type: Number, required: true },
    held: { type: Number, required: true },
    booked: { type: Number, required: true },
    status: { type: String, required: true },
    version: { type: Number, required: true },
    synthetic: { type: Boolean, required: true, default: false },
    appliedAt: { type: Date, required: true },
  },
  { versionKey: false, autoIndex: false },
);
slotFactSchema.index({ slotId: 1 }, { unique: true, name: 'slot_unique' });
slotFactSchema.index({ outletId: 1, serviceDate: 1 }, { name: 'outlet_date' });

export const SlotFactModel = model<SlotFact>('SlotFact', slotFactSchema, 'slotFacts');

export interface PaymentFact {
  _id: Types.ObjectId;
  orderId: string;
  outletId: string | null;
  attemptId: string | null;
  /** Money received from the customer online. Refunds are tracked beside it, never netted in. */
  capturedPaise: number;
  refundedPaise: number;
  synthetic: boolean;
  appliedAt: Date;
}

const paymentFactSchema = new Schema<PaymentFact>(
  {
    orderId: { type: String, required: true },
    outletId: { type: String, default: null },
    attemptId: { type: String, default: null },
    capturedPaise: { type: Number, required: true, default: 0 },
    refundedPaise: { type: Number, required: true, default: 0 },
    synthetic: { type: Boolean, required: true, default: false },
    appliedAt: { type: Date, required: true },
  },
  { versionKey: false, autoIndex: false },
);
paymentFactSchema.index({ orderId: 1 }, { unique: true, name: 'order_unique' });

export const PaymentFactModel = model<PaymentFact>(
  'PaymentFact',
  paymentFactSchema,
  'paymentFacts',
);

/** One row that says how fresh the projection is. Synthetic seeding never touches it. */
export interface ProjectionState {
  _id: string;
  lastEventOccurredAt: Date | null;
  lastAppliedAt: Date | null;
  lastProcessingDelayMs: number | null;
  applied: number;
  staleIgnored: number;
}

const stateSchema = new Schema<ProjectionState>(
  {
    _id: { type: String, required: true },
    lastEventOccurredAt: date,
    lastAppliedAt: date,
    lastProcessingDelayMs: { type: Number, default: null },
    applied: { type: Number, required: true, default: 0 },
    staleIgnored: { type: Number, required: true, default: 0 },
  },
  { versionKey: false, autoIndex: false },
);

export const ProjectionStateModel = model<ProjectionState>(
  'ProjectionState',
  stateSchema,
  'projectionState',
);

/** Where an interrupted rebuild resumes from. */
export interface Checkpoint {
  _id: string;
  after: string | null;
  completedAt: Date | null;
  updatedAt: Date;
}
const checkpointSchema = new Schema<Checkpoint>(
  {
    _id: { type: String, required: true },
    after: { type: String, default: null },
    completedAt: date,
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false, autoIndex: false },
);
export const CheckpointModel = model<Checkpoint>('Checkpoint', checkpointSchema, 'checkpoints');
