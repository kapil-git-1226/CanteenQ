import { Schema, model, type Types } from 'mongoose';

export interface SessionRecord {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  /** All tokens descended from one login share a family; reuse revokes the whole family. */
  familyId: string;
  /** SHA-256 of the opaque refresh token. The raw token is never stored. */
  tokenHash: string;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
  userAgent?: string | null;
  /** TTL anchor: retained 30 days past expiry so reuse of old tokens is still detected. */
  purgeAt: Date;
  createdAt: Date;
}

const sessionSchema = new Schema<SessionRecord>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    familyId: { type: String, required: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    userAgent: { type: String, default: null, maxlength: 256 },
    purgeAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, autoIndex: false },
);

sessionSchema.index({ tokenHash: 1 }, { unique: true, name: 'tokenHash_unique' });
sessionSchema.index({ userId: 1, familyId: 1 }, { name: 'user_family' });
sessionSchema.index({ familyId: 1 }, { name: 'family' });
sessionSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0, name: 'purge_ttl' });

export const SessionModel = model<SessionRecord>('Session', sessionSchema, 'sessions');
