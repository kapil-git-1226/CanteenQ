import type { ClientSession } from 'mongoose';
import {
  SLOT_CONFIG_DEFAULTS,
  SlotConfigModel,
  type SlotConfigRecord,
} from '../models/slot-config.model.js';
import { isDuplicateKeyError } from './mongo-errors.js';

export interface OutletProjection {
  outletId: string;
  openTime: string;
  closeTime: string;
  timezone: string;
  active: boolean;
  configVersion: number;
}

export interface SchedulingValues {
  durationMins: number;
  defaultCapacity: number;
  cutoffMins: number;
}

export class SlotConfigRepository {
  findById(outletId: string, session?: ClientSession): Promise<SlotConfigRecord | null> {
    return SlotConfigModel.findById(outletId)
      .session(session ?? null)
      .lean<SlotConfigRecord>()
      .exec();
  }

  /** Every configured outlet id, for startup reconciliation and the generation worker. */
  async listAll(): Promise<SlotConfigRecord[]> {
    return SlotConfigModel.find().sort({ _id: 1 }).lean<SlotConfigRecord[]>().exec();
  }

  /**
   * Apply a catalog outlet snapshot. The projection only moves forward: a snapshot older than the
   * one already applied is ignored. The first snapshot creates the config with default scheduling.
   * Idempotent, so it does not need an inbox record.
   */
  async applyProjection(p: OutletProjection): Promise<'created' | 'updated' | 'stale'> {
    const projection = {
      openTime: p.openTime,
      closeTime: p.closeTime,
      timezone: p.timezone,
      outletActive: p.active,
      outletConfigVersion: p.configVersion,
    };
    try {
      const r = await SlotConfigModel.updateOne(
        { _id: p.outletId, outletConfigVersion: { $lte: p.configVersion } },
        {
          $set: projection,
          $inc: { version: 1 },
          $setOnInsert: { ...SLOT_CONFIG_DEFAULTS },
        },
        { upsert: true },
      );
      return r.upsertedCount > 0 ? 'created' : 'updated';
    } catch (err) {
      // The filter matched nothing and an upsert would collide on `_id`: the stored projection is
      // newer than this snapshot, or another writer just created the row.
      if (isDuplicateKeyError(err)) return 'stale';
      throw err;
    }
  }

  async updateScheduling(
    outletId: string,
    values: SchedulingValues,
  ): Promise<SlotConfigRecord | null> {
    return SlotConfigModel.findByIdAndUpdate(
      outletId,
      { $set: values, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<SlotConfigRecord>()
      .exec();
  }
}
