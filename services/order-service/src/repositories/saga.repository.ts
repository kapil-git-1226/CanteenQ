import type { ClientSession } from 'mongoose';
import type { SagaView } from '../domain/saga.js';
import { SagaModel, type SagaRecord } from '../models/saga.model.js';

export interface NewSaga {
  orderId: string;
  view: SagaView;
  deadline: Date;
  nextAttemptAt: Date;
}

export interface SagaWrite {
  view: SagaView;
  attempts: number;
  nextAttemptAt: Date;
  lastError?: string | null;
}

export class SagaRepository {
  async insert(data: NewSaga, session: ClientSession): Promise<SagaRecord> {
    const docs = await SagaModel.create(
      [
        {
          orderId: data.orderId,
          kind: data.view.kind,
          state: data.view.state,
          step: data.view.step,
          flags: data.view.flags,
          failureReason: data.view.failureReason,
          deadline: data.deadline,
          stepVersion: 1,
          attempts: 0,
          nextAttemptAt: data.nextAttemptAt,
          lastError: null,
          leaseUntil: null,
          leaseVersion: 0,
        },
      ],
      { session },
    );
    return docs[0]!.toObject();
  }

  /** The one saga still working on this order (a settled checkout saga is not "active"). */
  findActiveByOrderId(orderId: string, session?: ClientSession): Promise<SagaRecord | null> {
    return SagaModel.findOne({
      orderId,
      state: { $in: ['RUNNING', 'COMPENSATING', 'NEEDS_REVIEW'] },
    })
      .session(session ?? null)
      .lean<SagaRecord>()
      .exec();
  }

  findById(id: string, session?: ClientSession): Promise<SagaRecord | null> {
    return SagaModel.findById(id)
      .session(session ?? null)
      .lean<SagaRecord>()
      .exec();
  }

  findByOrderAndKind(
    orderId: string,
    kind: 'checkout' | 'cancel',
    session?: ClientSession,
  ): Promise<SagaRecord | null> {
    return SagaModel.findOne({ orderId, kind })
      .session(session ?? null)
      .lean<SagaRecord>()
      .exec();
  }

  /**
   * Persist a transition only if nobody else changed the saga since it was read (`stepVersion`).
   * Returns false when the guard no longer matches; the surrounding transaction then retries.
   */
  async save(saga: SagaRecord, write: SagaWrite, session: ClientSession): Promise<boolean> {
    const r = await SagaModel.updateOne(
      { _id: saga._id, stepVersion: saga.stepVersion },
      {
        $set: {
          state: write.view.state,
          step: write.view.step,
          flags: write.view.flags,
          failureReason: write.view.failureReason,
          attempts: write.attempts,
          nextAttemptAt: write.nextAttemptAt,
          lastError: write.lastError ?? null,
          leaseUntil: null,
        },
        $inc: { stepVersion: 1 },
      },
      { session },
    );
    return r.modifiedCount === 1;
  }

  /**
   * What an operator should be told about: sagas still active long after a checkout deadline
   * should have ended them, and sagas that gave up (`NEEDS_REVIEW`).
   */
  async healthCounts(
    now: Date,
    staleMs: number,
  ): Promise<{
    active: number;
    compensating: number;
    stale: number;
    needsReview: number;
    oldestActiveAgeMs: number;
  }> {
    const cutoff = new Date(now.getTime() - staleMs);
    const [active, compensating, stale, needsReview, oldest] = await Promise.all([
      SagaModel.countDocuments({ state: { $in: ['RUNNING', 'COMPENSATING'] } }),
      SagaModel.countDocuments({ state: 'COMPENSATING' }),
      SagaModel.countDocuments({
        state: { $in: ['RUNNING', 'COMPENSATING'] },
        createdAt: { $lt: cutoff },
      }),
      SagaModel.countDocuments({ state: 'NEEDS_REVIEW' }),
      SagaModel.findOne({ state: { $in: ['RUNNING', 'COMPENSATING'] } })
        .sort({ createdAt: 1 })
        .select({ createdAt: 1 })
        .lean<{ createdAt: Date }>()
        .exec(),
    ]);
    return {
      active,
      compensating,
      stale,
      needsReview,
      oldestActiveAgeMs: oldest ? Math.max(0, now.getTime() - oldest.createdAt.getTime()) : 0,
    };
  }

  /**
   * Claim one saga whose next attempt is due. The lease keeps two workers from re-sending the same
   * step; it is not exclusivity on its own, because every state change still goes through the
   * `stepVersion` compare-and-set in `save`.
   */
  leaseDue(now: Date, leaseMs: number): Promise<SagaRecord | null> {
    return SagaModel.findOneAndUpdate(
      {
        state: { $in: ['RUNNING', 'COMPENSATING'] },
        nextAttemptAt: { $lte: now },
        $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
      },
      { $set: { leaseUntil: new Date(now.getTime() + leaseMs) }, $inc: { leaseVersion: 1 } },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    )
      .lean<SagaRecord>()
      .exec();
  }
}
