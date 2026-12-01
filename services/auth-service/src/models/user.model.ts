import type { Role } from '@canteenq/contracts';
import { Schema, model, type Types } from 'mongoose';

export interface UserRecord {
  _id: Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  rollNo?: string | null;
  phone?: string | null;
  outletId?: string | null;
  isBlocked: boolean;
  noShowCount: number;
  /** Incremented on block and role change: tokens carrying an older value are revoked. */
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserRecord>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, required: true, enum: ['student', 'staff', 'admin'] },
    rollNo: { type: String, default: null },
    phone: { type: String, default: null },
    outletId: { type: String, default: null },
    isBlocked: { type: Boolean, required: true, default: false },
    noShowCount: { type: Number, required: true, default: 0, min: 0 },
    tokenVersion: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

/** Indexes are created explicitly at startup (`ensureIndexes`), never implicitly. */
userSchema.index({ email: 1 }, { unique: true, name: 'email_unique' });
userSchema.index({ role: 1, outletId: 1 }, { name: 'role_outlet' });
userSchema.index({ createdAt: 1, _id: 1 }, { name: 'created_stable_sort' });

export const UserModel = model<UserRecord>('User', userSchema, 'users');
