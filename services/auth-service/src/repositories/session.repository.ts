import type { ClientSession, Types } from 'mongoose';
import { SessionModel, type SessionRecord } from '../models/session.model.js';

export interface NewSession {
  userId: Types.ObjectId;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  purgeAt: Date;
  userAgent?: string | undefined;
}

export class SessionRepository {
  async insert(data: NewSession, session?: ClientSession): Promise<void> {
    await SessionModel.create(
      [
        {
          userId: data.userId,
          familyId: data.familyId,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          purgeAt: data.purgeAt,
          userAgent: data.userAgent?.slice(0, 256) ?? null,
          consumedAt: null,
          revokedAt: null,
        },
      ],
      { session },
    );
  }

  /**
   * Atomically mark a live token as consumed. Exactly one concurrent caller gets the document back;
   * everyone else gets null. Returns the pre-update document.
   */
  consume(tokenHash: string, now: Date, session: ClientSession): Promise<SessionRecord | null> {
    return SessionModel.findOneAndUpdate(
      { tokenHash, consumedAt: null, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { consumedAt: now } },
      { returnDocument: 'before', session },
    )
      .lean<SessionRecord>()
      .exec();
  }

  findByHash(tokenHash: string): Promise<SessionRecord | null> {
    return SessionModel.findOne({ tokenHash }).lean<SessionRecord>().exec();
  }

  async revokeFamily(familyId: string, now: Date, session?: ClientSession): Promise<number> {
    const r = await SessionModel.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: now } },
      { session },
    ).exec();
    return r.modifiedCount;
  }

  async revokeAllForUser(
    userId: Types.ObjectId,
    now: Date,
    session?: ClientSession,
  ): Promise<number> {
    const r = await SessionModel.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: now } },
      { session },
    ).exec();
    return r.modifiedCount;
  }

  countActiveForUser(userId: Types.ObjectId, now: Date): Promise<number> {
    return SessionModel.countDocuments({
      userId,
      revokedAt: null,
      consumedAt: null,
      expiresAt: { $gt: now },
    }).exec();
  }
}
