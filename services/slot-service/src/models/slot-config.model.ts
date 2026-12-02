import { Schema, model } from 'mongoose';

/**
 * One row per outlet (`_id` is the outlet id). Opening hours, timezone and the active flag are a
 * projection of the catalog outlet; the scheduling fields are owned here (planning.md section 4).
 */
export interface SlotConfigRecord {
  _id: string;
  openTime: string;
  closeTime: string;
  timezone: string;
  outletActive: boolean;
  /** `configVersion` of the catalog outlet this projection was taken from; only moves forward. */
  outletConfigVersion: number;
  durationMins: number;
  defaultCapacity: number;
  cutoffMins: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export const SLOT_CONFIG_DEFAULTS = {
  durationMins: 15,
  defaultCapacity: 10,
  cutoffMins: 10,
} as const;

const slotConfigSchema = new Schema<SlotConfigRecord>(
  {
    _id: { type: String, required: true },
    openTime: { type: String, required: true },
    closeTime: { type: String, required: true },
    timezone: { type: String, required: true },
    outletActive: { type: Boolean, required: true },
    outletConfigVersion: { type: Number, required: true, default: 0, min: 0 },
    durationMins: { type: Number, required: true, min: 1 },
    defaultCapacity: { type: Number, required: true, min: 1 },
    cutoffMins: { type: Number, required: true, min: 0 },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

export const SlotConfigModel = model<SlotConfigRecord>(
  'SlotConfig',
  slotConfigSchema,
  'slotConfigs',
);
