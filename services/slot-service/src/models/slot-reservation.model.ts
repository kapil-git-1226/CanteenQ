import { Schema, model, type Types } from 'mongoose';

export type SlotReservationState = 'HELD' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';

/**
 * One row per orderId (unique). A row with `tombstone: true` records that a release arrived
 * before any reserve, so a late reserve or confirm can never resurrect the order.
 */
export interface SlotReservationRecord {
  _id: Types.ObjectId;
  orderId: string;
  slotId: string;
  outletId: string;
  serviceDate: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  /** `startsAt` minus the cutoff at reserve time; a later cancellation is judged against it. */
  cutoffAt: Date | null;
  state: SlotReservationState;
  tombstone: boolean;
  requestHash: string | null;
  expiresAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const reservationSchema = new Schema<SlotReservationRecord>(
  {
    orderId: { type: String, required: true },
    // Not `required`: a tombstone row may not know its slot or outlet, and Mongoose's required
    // check rejects an empty string.
    slotId: { type: String, default: '' },
    outletId: { type: String, default: '' },
    serviceDate: { type: String, default: null },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    cutoffAt: { type: Date, default: null },
    state: { type: String, required: true, enum: ['HELD', 'CONFIRMED', 'RELEASED', 'EXPIRED'] },
    tombstone: { type: Boolean, required: true, default: false },
    requestHash: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

reservationSchema.index({ orderId: 1 }, { unique: true, name: 'orderId_unique' });
reservationSchema.index({ slotId: 1, state: 1 }, { name: 'slot_state' });
reservationSchema.index({ state: 1, expiresAt: 1 }, { name: 'state_expiry' });

export const SlotReservationModel = model<SlotReservationRecord>(
  'SlotReservation',
  reservationSchema,
  'slotReservations',
);
