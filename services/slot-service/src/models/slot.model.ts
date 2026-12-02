import { Schema, model, type Types } from 'mongoose';

export type SlotStatusValue = 'open' | 'closed';

/**
 * One bookable pickup window. Invariant: held + booked <= capacity and no counter is negative.
 * `booked` counts confirmed reservations (including historical occupancy); `held` counts
 * unconfirmed holds that have not expired.
 */
export interface SlotRecord {
  _id: Types.ObjectId;
  outletId: string;
  serviceDate: string;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  held: number;
  booked: number;
  /** Confirmed orders cancelled after the cutoff; their occupancy stays in `booked`. */
  cancelledAfterCutoff: number;
  status: SlotStatusValue;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const slotSchema = new Schema<SlotRecord>(
  {
    outletId: { type: String, required: true },
    serviceDate: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    capacity: { type: Number, required: true, min: 0 },
    held: { type: Number, required: true, default: 0, min: 0 },
    booked: { type: Number, required: true, default: 0, min: 0 },
    cancelledAfterCutoff: { type: Number, required: true, default: 0, min: 0 },
    status: { type: String, required: true, enum: ['open', 'closed'], default: 'open' },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

slotSchema.index(
  { outletId: 1, serviceDate: 1, startTime: 1 },
  { unique: true, name: 'outlet_date_start_unique' },
);
slotSchema.index({ outletId: 1, serviceDate: 1, status: 1 }, { name: 'outlet_date_status' });

export const SlotModel = model<SlotRecord>('Slot', slotSchema, 'slots');
