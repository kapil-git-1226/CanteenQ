import type { ClientSession } from 'mongoose';
import { SlotModel, type SlotRecord, type SlotStatusValue } from '../models/slot.model.js';

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const DUPLICATE_KEY = 11000;

export interface GeneratedSlot {
  outletId: string;
  serviceDate: string;
  startTime: string;
  endTime: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
}

export class SlotRepository {
  findById(slotId: string, session?: ClientSession): Promise<SlotRecord | null> {
    if (!OBJECT_ID.test(slotId)) return Promise.resolve(null);
    return SlotModel.findById(slotId)
      .session(session ?? null)
      .lean<SlotRecord>()
      .exec();
  }

  /** One page of slots in id order, for rebuilding the analytics projection. */
  listSnapshotPage(after: string | null, limit: number): Promise<SlotRecord[]> {
    return SlotModel.find(after && OBJECT_ID.test(after) ? { _id: { $gt: after } } : {})
      .sort({ _id: 1 })
      .limit(limit)
      .lean<SlotRecord[]>()
      .exec();
  }

  listForDate(outletId: string, serviceDate: string): Promise<SlotRecord[]> {
    return SlotModel.find({ outletId, serviceDate })
      .sort({ startTime: 1 })
      .lean<SlotRecord[]>()
      .exec();
  }

  /**
   * The one place a hold is taken. A single conditional update checks every rule and increments
   * `held` in the same step, so two concurrent reservations can never both take the last place
   * (planning.md section 4). Returns the slot after the change, or null if any rule failed.
   */
  async tryHold(
    slotId: string,
    outletId: string,
    now: Date,
    cutoffMins: number,
    session: ClientSession,
  ): Promise<SlotRecord | null> {
    if (!OBJECT_ID.test(slotId)) return null;
    return SlotModel.findOneAndUpdate(
      {
        _id: slotId,
        outletId,
        status: 'open',
        startsAt: { $gt: new Date(now.getTime() + cutoffMins * 60_000) },
        $expr: { $lt: [{ $add: ['$held', '$booked'] }, '$capacity'] },
      },
      { $inc: { held: 1, version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotRecord>()
      .exec();
  }

  /** held -> booked. Null means no hold was counted, which would break the invariant. */
  confirmHold(slotId: string, session: ClientSession): Promise<SlotRecord | null> {
    return SlotModel.findOneAndUpdate(
      { _id: slotId, held: { $gte: 1 } },
      { $inc: { held: -1, booked: 1, version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotRecord>()
      .exec();
  }

  releaseHold(slotId: string, session: ClientSession): Promise<SlotRecord | null> {
    return SlotModel.findOneAndUpdate(
      { _id: slotId, held: { $gte: 1 } },
      { $inc: { held: -1, version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotRecord>()
      .exec();
  }

  /**
   * Cancel a confirmed place. Before the cutoff the place is returned to the pool; after it the
   * occupancy stays in `booked` (history) and the cancellation is counted separately.
   */
  releaseBooked(
    slotId: string,
    beforeCutoff: boolean,
    session: ClientSession,
  ): Promise<SlotRecord | null> {
    return SlotModel.findOneAndUpdate(
      beforeCutoff ? { _id: slotId, booked: { $gte: 1 } } : { _id: slotId },
      beforeCutoff
        ? { $inc: { booked: -1, version: 1 } }
        : { $inc: { cancelledAfterCutoff: 1, version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotRecord>()
      .exec();
  }

  /**
   * Idempotent bulk create: an existing (outlet, date, start) is left untouched, never rewritten,
   * so slots that already have bookings keep their window and capacity. Returns how many were new.
   * Two concurrent generators can collide on the unique index; the loser retries and finds the row.
   */
  async insertMissing(slots: GeneratedSlot[]): Promise<number> {
    if (slots.length === 0) return 0;
    const ops = slots.map((s) => ({
      updateOne: {
        filter: { outletId: s.outletId, serviceDate: s.serviceDate, startTime: s.startTime },
        update: {
          $setOnInsert: {
            ...s,
            held: 0,
            booked: 0,
            cancelledAfterCutoff: 0,
            status: 'open' as SlotStatusValue,
            version: 1,
          },
        },
        upsert: true,
      },
    }));
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await SlotModel.bulkWrite(ops, { ordered: false });
        return result.upsertedCount;
      } catch (err) {
        const code = (err as { code?: number; writeErrors?: { code?: number }[] }) ?? {};
        const onlyDuplicates =
          code.code === DUPLICATE_KEY ||
          (code.writeErrors?.length && code.writeErrors.every((e) => e.code === DUPLICATE_KEY));
        if (!onlyDuplicates || attempt >= 2) throw err;
      }
    }
  }

  /**
   * Compare-and-set edit. A capacity change only applies when it still covers held + booked, in
   * the same atomic step, so it can never push the slot below what is already committed.
   */
  patch(
    slotId: string,
    expectedVersion: number,
    change: { capacity?: number | undefined; status?: SlotStatusValue | undefined },
    session: ClientSession,
  ): Promise<SlotRecord | null> {
    const $set: Record<string, unknown> = {};
    if (change.capacity !== undefined) $set['capacity'] = change.capacity;
    if (change.status !== undefined) $set['status'] = change.status;
    return SlotModel.findOneAndUpdate(
      {
        _id: slotId,
        version: expectedVersion,
        ...(change.capacity !== undefined
          ? { $expr: { $gte: [change.capacity, { $add: ['$held', '$booked'] }] } }
          : {}),
      },
      { $set, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotRecord>()
      .exec();
  }
}
