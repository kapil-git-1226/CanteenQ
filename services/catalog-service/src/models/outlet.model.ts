import { Schema, model } from 'mongoose';

/**
 * `_id` is the opaque outlet ID used everywhere else (auth staff, orders, slots), not an
 * auto-generated ObjectId, so every service can reference it without a lookup.
 */
export interface OutletRecord {
  _id: string;
  name: string;
  location: string;
  timezone: string;
  openTime: string;
  closeTime: string;
  active: boolean;
  configVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const outletSchema = new Schema<OutletRecord>(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    location: { type: String, required: true, trim: true },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    openTime: { type: String, required: true },
    closeTime: { type: String, required: true },
    active: { type: Boolean, required: true, default: true },
    configVersion: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false, _id: false },
);

export const OutletModel = model<OutletRecord>('Outlet', outletSchema, 'outlets');
