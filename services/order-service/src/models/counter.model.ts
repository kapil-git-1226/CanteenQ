import { Schema, model } from 'mongoose';

/** `_id` is `<outletId>:<serviceDate>`; `seq` is the last token handed out that day. */
export interface CounterRecord {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<CounterRecord>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0, min: 0 },
  },
  { versionKey: false, autoIndex: false },
);

export const CounterModel = model<CounterRecord>('Counter', counterSchema, 'counters');
