import { Schema, model, type Types } from 'mongoose';

export type ReservationState = 'HELD' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';

export interface ReservationItemSnapshot {
  menuItemId: string;
  name: string;
  pricePaise: number;
  qty: number;
}

/**
 * One row per orderId (unique). A row with `tombstone: true` and empty `items` records that a
 * release arrived before any reserve for that orderId, so a late reserve/confirm never resurrects
 * a released order (planning.md section 4 and 5).
 */
export interface StockReservationRecord {
  _id: Types.ObjectId;
  orderId: string;
  outletId: string;
  serviceDate: string | null;
  items: ReservationItemSnapshot[];
  totalPaise: number;
  state: ReservationState;
  tombstone: boolean;
  requestHash: string | null;
  expiresAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const itemSnapshotSchema = new Schema<ReservationItemSnapshot>(
  {
    menuItemId: { type: String, required: true },
    name: { type: String, required: true },
    pricePaise: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const reservationSchema = new Schema<StockReservationRecord>(
  {
    orderId: { type: String, required: true },
    // Not required: a tombstone row (a release with no prior reserve) may not know its outlet,
    // and Mongoose's default String required-check rejects an empty string, not just null/undefined.
    outletId: { type: String, default: '' },
    serviceDate: { type: String, default: null },
    items: { type: [itemSnapshotSchema], required: true, default: [] },
    totalPaise: { type: Number, required: true, default: 0, min: 0 },
    state: { type: String, required: true, enum: ['HELD', 'CONFIRMED', 'RELEASED', 'EXPIRED'] },
    tombstone: { type: Boolean, required: true, default: false },
    requestHash: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

reservationSchema.index({ orderId: 1 }, { unique: true, name: 'orderId_unique' });
reservationSchema.index({ state: 1, expiresAt: 1 }, { name: 'state_expiry' });

export const ReservationModel = model<StockReservationRecord>(
  'StockReservation',
  reservationSchema,
  'stockReservations',
);
