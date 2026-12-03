import type { OrderFailureReason, OrderStatus, PaymentMethod } from '@canteenq/contracts';
import { Schema, model, type Types } from 'mongoose';

export interface OrderItemRecord {
  menuItemId: string;
  /** Null until the catalog has priced the cart; then the authoritative snapshot. */
  name: string | null;
  pricePaise: number | null;
  qty: number;
}

export interface OrderHistoryRecord {
  status: OrderStatus;
  at: Date;
  note: string | null;
}

export interface OrderRecord {
  _id: Types.ObjectId;
  userId: string;
  outletId: string;
  slotId: string;
  serviceDate: string;
  slotStartsAt: Date;
  slotEndsAt: Date;
  items: OrderItemRecord[];
  totalPaise: number | null;
  /** Assigned in the same transaction that sets PLACED; null before. Unique per outlet and day. */
  tokenNumber: number | null;
  /** SHA-256 of the pickup code, so staff can look an order up without storing the code. */
  pickupCodeHash: string | null;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: string;
  failureReason: OrderFailureReason | null;
  history: OrderHistoryRecord[];
  idempotencyKey: string;
  requestHash: string;
  /** When the student arrived (recorded, never inferred). Null means no check-in was recorded. */
  checkInAt: Date | null;
  readyAt: Date | null;
  pickedUpAt: Date | null;
  noShowAt: Date | null;
  /** Set when staff record the counter payment; with who did it. */
  paymentRecordedAt: Date | null;
  paymentRecordedBy: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const itemSchema = new Schema<OrderItemRecord>(
  {
    menuItemId: { type: String, required: true },
    name: { type: String, default: null },
    pricePaise: { type: Number, default: null, min: 0 },
    qty: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const historySchema = new Schema<OrderHistoryRecord>(
  {
    status: { type: String, required: true },
    at: { type: Date, required: true },
    note: { type: String, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema<OrderRecord>(
  {
    userId: { type: String, required: true },
    outletId: { type: String, required: true },
    slotId: { type: String, required: true },
    serviceDate: { type: String, required: true },
    slotStartsAt: { type: Date, required: true },
    slotEndsAt: { type: Date, required: true },
    items: { type: [itemSchema], required: true },
    totalPaise: { type: Number, default: null, min: 0 },
    tokenNumber: { type: Number, default: null, min: 1 },
    pickupCodeHash: { type: String, default: null },
    status: { type: String, required: true },
    paymentMethod: { type: String, required: true, enum: ['PAY_AT_COUNTER', 'ONLINE'] },
    paymentStatus: { type: String, required: true },
    failureReason: { type: String, default: null },
    history: { type: [historySchema], default: [] },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true },
    checkInAt: { type: Date, default: null },
    readyAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    noShowAt: { type: Date, default: null },
    paymentRecordedAt: { type: Date, default: null },
    paymentRecordedBy: { type: String, default: null },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

orderSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true, name: 'user_key_unique' });
// One token per outlet and day, enforced by the database. Partial: unplaced orders have none.
orderSchema.index(
  { outletId: 1, serviceDate: 1, tokenNumber: 1 },
  {
    unique: true,
    name: 'outlet_date_token_unique',
    partialFilterExpression: { tokenNumber: { $type: 'number' } },
  },
);
orderSchema.index({ userId: 1, createdAt: -1 }, { name: 'user_created' });
orderSchema.index({ outletId: 1, slotId: 1, status: 1 }, { name: 'outlet_slot_status' });
orderSchema.index({ outletId: 1, pickupCodeHash: 1 }, { name: 'outlet_code_hash', sparse: true });
// The no-show worker looks for READY orders whose window ended long enough ago.
orderSchema.index({ status: 1, slotEndsAt: 1 }, { name: 'status_slot_end' });

export const OrderModel = model<OrderRecord>('Order', orderSchema, 'orders');
