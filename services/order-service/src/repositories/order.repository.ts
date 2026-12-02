import type { OrderFailureReason, OrderStatus, PaymentMethod } from '@canteenq/contracts';
import type { ClientSession } from 'mongoose';
import { OrderModel, type OrderItemRecord, type OrderRecord } from '../models/order.model.js';

const OBJECT_ID = /^[0-9a-f]{24}$/i;

export interface NewOrder {
  userId: string;
  outletId: string;
  slotId: string;
  serviceDate: string;
  slotStartsAt: Date;
  slotEndsAt: Date;
  items: { menuItemId: string; qty: number }[];
  paymentMethod: PaymentMethod;
  idempotencyKey: string;
  requestHash: string;
}

export interface TransitionPatch {
  status: OrderStatus;
  note?: string | null;
  failureReason?: OrderFailureReason | null;
  tokenNumber?: number;
  pickupCodeHash?: string;
}

export class OrderRepository {
  findById(id: string, session?: ClientSession): Promise<OrderRecord | null> {
    if (!OBJECT_ID.test(id)) return Promise.resolve(null);
    return OrderModel.findById(id)
      .session(session ?? null)
      .lean<OrderRecord>()
      .exec();
  }

  findByUserKey(
    userId: string,
    idempotencyKey: string,
    session?: ClientSession,
  ): Promise<OrderRecord | null> {
    return OrderModel.findOne({ userId, idempotencyKey })
      .session(session ?? null)
      .lean<OrderRecord>()
      .exec();
  }

  async listByUser(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: OrderRecord[]; total: number }> {
    const filter = { userId };
    const [items, total] = await Promise.all([
      OrderModel.find(filter)
        .sort({ createdAt: -1, _id: -1 }) // _id breaks ties so pages never overlap
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<OrderRecord[]>()
        .exec(),
      OrderModel.countDocuments(filter),
    ]);
    return { items, total };
  }

  async insert(data: NewOrder, now: Date, session: ClientSession): Promise<OrderRecord> {
    const docs = await OrderModel.create(
      [
        {
          ...data,
          status: 'PENDING_CHECKOUT' as OrderStatus,
          paymentStatus: data.paymentMethod === 'PAY_AT_COUNTER' ? 'PAY_AT_COUNTER' : 'PENDING',
          items: data.items.map((i) => ({ ...i, name: null, pricePaise: null })),
          totalPaise: null,
          tokenNumber: null,
          pickupCodeHash: null,
          failureReason: null,
          history: [{ status: 'PENDING_CHECKOUT', at: now, note: null }],
          version: 1,
        },
      ],
      { session },
    );
    return docs[0]!.toObject();
  }

  /**
   * Compare-and-set a status change. It only applies if the order is still in one of `from`, so a
   * late or duplicate transition (a cancel racing an acceptance, a replayed reply) matches nothing
   * and cannot overwrite a newer state. History is appended in the same atomic update.
   */
  transition(
    orderId: string,
    from: OrderStatus | OrderStatus[],
    patch: TransitionPatch,
    now: Date,
    session: ClientSession,
  ): Promise<OrderRecord | null> {
    const set: Record<string, unknown> = { status: patch.status };
    if (patch.failureReason !== undefined) set['failureReason'] = patch.failureReason;
    if (patch.tokenNumber !== undefined) set['tokenNumber'] = patch.tokenNumber;
    if (patch.pickupCodeHash !== undefined) set['pickupCodeHash'] = patch.pickupCodeHash;
    return OrderModel.findOneAndUpdate(
      { _id: orderId, status: { $in: Array.isArray(from) ? from : [from] } },
      {
        $set: set,
        $push: { history: { status: patch.status, at: now, note: patch.note ?? null } },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', session },
    )
      .lean<OrderRecord>()
      .exec();
  }

  /** Record the catalog's authoritative names and prices for the cart. */
  setPricing(
    orderId: string,
    items: OrderItemRecord[],
    totalPaise: number,
    session: ClientSession,
  ): Promise<OrderRecord | null> {
    return OrderModel.findOneAndUpdate(
      { _id: orderId, status: 'PENDING_CHECKOUT' },
      { $set: { items, totalPaise }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<OrderRecord>()
      .exec();
  }
}
