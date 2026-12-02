import type { ClientSession } from 'mongoose';
import { CounterModel } from '../models/counter.model.js';

export class CounterRepository {
  /**
   * The next token for an outlet and day. The increment happens inside the caller's transaction,
   * which also sets the order to PLACED, so a token is never consumed by an order that did not get
   * it. The unique index on (outlet, date, token) is the backstop.
   */
  async nextToken(outletId: string, serviceDate: string, session: ClientSession): Promise<number> {
    const doc = await CounterModel.findOneAndUpdate(
      { _id: `${outletId}:${serviceDate}` },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', session },
    )
      .lean()
      .exec();
    return doc!.seq;
  }
}
