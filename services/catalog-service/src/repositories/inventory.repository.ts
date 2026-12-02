import type { ClientSession } from 'mongoose';
import { InventoryModel, type InventoryRecord } from '../models/inventory.model.js';

export class InventoryRepository {
  /**
   * Materialize the row if this is its first touch (idempotent upsert), then atomically reserve
   * `qty` only if enough is available. Returns false on insufficient stock; the caller aborts the
   * whole transaction, rolling back any earlier items reserved in the same attempt
   * (planning.md section 4: multi-item reserve is one local transaction).
   */
  async tryReserve(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    qty: number,
    templateLimit: number,
    session: ClientSession,
  ): Promise<boolean> {
    await InventoryModel.updateOne(
      { outletId, menuItemId, serviceDate },
      {
        $setOnInsert: {
          outletId,
          menuItemId,
          serviceDate,
          limit: templateLimit,
          held: 0,
          allocated: 0,
          available: templateLimit,
          version: 1,
        },
      },
      { upsert: true, session },
    );
    const r = await InventoryModel.updateOne(
      { outletId, menuItemId, serviceDate, available: { $gte: qty } },
      { $inc: { held: qty, available: -qty, version: 1 } },
      { session },
    );
    return r.modifiedCount === 1;
  }

  /** No matching row (unlimited item never materialized) is a silent no-op, not an error. */
  async confirmHold(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    qty: number,
    session: ClientSession,
  ): Promise<void> {
    await InventoryModel.updateOne(
      { outletId, menuItemId, serviceDate, held: { $gte: qty } },
      { $inc: { held: -qty, allocated: qty, version: 1 } },
      { session },
    );
  }

  async releaseHeld(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    qty: number,
    session: ClientSession,
  ): Promise<void> {
    await InventoryModel.updateOne(
      { outletId, menuItemId, serviceDate, held: { $gte: qty } },
      { $inc: { held: -qty, available: qty, version: 1 } },
      { session },
    );
  }

  async releaseAllocated(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    qty: number,
    session: ClientSession,
  ): Promise<void> {
    await InventoryModel.updateOne(
      { outletId, menuItemId, serviceDate, allocated: { $gte: qty } },
      { $inc: { allocated: -qty, available: qty, version: 1 } },
      { session },
    );
  }

  findOne(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    session?: ClientSession,
  ): Promise<InventoryRecord | null> {
    return InventoryModel.findOne({ outletId, menuItemId, serviceDate })
      .session(session ?? null)
      .lean<InventoryRecord>()
      .exec();
  }

  findManyForDate(
    outletId: string,
    menuItemIds: string[],
    serviceDate: string,
  ): Promise<InventoryRecord[]> {
    return InventoryModel.find({ outletId, menuItemId: { $in: menuItemIds }, serviceDate })
      .lean<InventoryRecord[]>()
      .exec();
  }

  /**
   * Admin stock adjustment for one date. Materializes the row with the new limit if absent;
   * otherwise CAS-updates on `version` and rejects a limit below what is already committed.
   */
  async adjustLimit(
    outletId: string,
    menuItemId: string,
    serviceDate: string,
    newLimit: number | null,
    session: ClientSession,
  ): Promise<{
    outcome: 'created' | 'updated' | 'conflict' | 'below_committed';
    record?: InventoryRecord;
  }> {
    const existing = await InventoryModel.findOne({ outletId, menuItemId, serviceDate })
      .session(session)
      .lean();
    if (!existing) {
      const doc = await InventoryModel.create(
        [
          {
            outletId,
            menuItemId,
            serviceDate,
            limit: newLimit,
            held: 0,
            allocated: 0,
            available: newLimit,
            version: 1,
          },
        ],
        { session },
      );
      return { outcome: 'created', record: doc[0]?.toObject() };
    }
    if (newLimit !== null && newLimit < existing.held + existing.allocated) {
      return { outcome: 'below_committed' };
    }
    const newAvailable = newLimit === null ? null : newLimit - existing.held - existing.allocated;
    const updated = await InventoryModel.findOneAndUpdate(
      { _id: existing._id, version: existing.version },
      { $set: { limit: newLimit, available: newAvailable }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<InventoryRecord>()
      .exec();
    if (!updated) return { outcome: 'conflict' };
    return { outcome: 'updated', record: updated };
  }
}
