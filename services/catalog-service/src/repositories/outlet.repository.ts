import type { ClientSession } from 'mongoose';
import { OutletModel, type OutletRecord } from '../models/outlet.model.js';

export class DuplicateOutletError extends Error {
  constructor() {
    super('outlet id already exists');
    this.name = 'DuplicateOutletError';
  }
}

export interface NewOutlet {
  outletId: string;
  name: string;
  location: string;
  timezone: string;
  openTime: string;
  closeTime: string;
}

export class OutletRepository {
  async create(data: NewOutlet): Promise<OutletRecord> {
    try {
      const doc = await OutletModel.create({
        _id: data.outletId,
        name: data.name,
        location: data.location,
        timezone: data.timezone,
        openTime: data.openTime,
        closeTime: data.closeTime,
        active: true,
        configVersion: 1,
      });
      return doc.toObject();
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw new DuplicateOutletError();
      throw err;
    }
  }

  findById(outletId: string, session?: ClientSession): Promise<OutletRecord | null> {
    return OutletModel.findById(outletId)
      .session(session ?? null)
      .lean<OutletRecord>()
      .exec();
  }

  list(page: number, limit: number): Promise<{ items: OutletRecord[]; total: number }> {
    return Promise.all([
      OutletModel.find({})
        .sort({ _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<OutletRecord[]>()
        .exec(),
      OutletModel.countDocuments({}).exec(),
    ]).then(([items, total]) => ({ items, total }));
  }

  /** Bumps `configVersion` on every update so consumers can detect a stale cached copy. */
  update(
    outletId: string,
    patch: Partial<Pick<OutletRecord, 'name' | 'location' | 'openTime' | 'closeTime' | 'active'>>,
  ): Promise<OutletRecord | null> {
    return OutletModel.findByIdAndUpdate(
      outletId,
      { $set: patch, $inc: { configVersion: 1 } },
      { returnDocument: 'after' },
    )
      .lean<OutletRecord>()
      .exec();
  }
}
