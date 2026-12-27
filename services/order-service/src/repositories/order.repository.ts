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
  /** Extra fields set in the same atomic update (timestamps such as `readyAt`). */
  set?: Record<string, unknown>;
  /** Extra guard: only apply when the order is at this version (staff send `expectedVersion`). */
  expectedVersion?: number;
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
    status?: 'PICKED_UP',
  ): Promise<{ items: OrderRecord[]; total: number }> {
    const filter = { userId, ...(status ? { status } : {}) };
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
    Object.assign(set, patch.set);
    return OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        status: { $in: Array.isArray(from) ? from : [from] },
        ...(patch.expectedVersion === undefined ? {} : { version: patch.expectedVersion }),
      },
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

  /**
   * Record how the customer's online payment stands. This is not a status change, so the order
   * `version` (which staff compare-and-set on) is left alone. Refund states only move forward:
   * `REFUND_PENDING` never overwrites `REFUNDED`.
   */
  async setPaymentStatus(
    orderId: string,
    status: string,
    session: ClientSession,
  ): Promise<OrderRecord | null> {
    const blocked: Record<string, string[]> = {
      PENDING: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'],
      FAILED: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'],
      UNKNOWN: ['CAPTURED', 'REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'],
      CAPTURED: ['REFUND_PENDING', 'REFUNDED', 'REFUND_FAILED'],
      REFUND_PENDING: ['REFUNDED', 'REFUND_FAILED'],
      REFUND_FAILED: ['REFUNDED'],
    };
    return OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        paymentMethod: 'ONLINE',
        paymentStatus: { $nin: [status, ...(blocked[status] ?? [])] },
      },
      { $set: { paymentStatus: status } },
      { returnDocument: 'after', session },
    )
      .lean<OrderRecord>()
      .exec();
  }

  /**
   * One page of orders for the analytics rebuild, in id order. Only states that have a lifecycle
   * event are included, so a rebuild and the live events describe the same set of orders; the
   * transient checkout states (pending, compensating, cancel pending) have none.
   */
  listSnapshotPage(after: string | null, limit: number): Promise<OrderRecord[]> {
    return OrderModel.find({
      status: { $nin: ['PENDING_CHECKOUT', 'COMPENSATING', 'CANCEL_PENDING'] },
      ...(after ? { _id: { $gt: after } } : {}),
    })
      .sort({ _id: 1 })
      .limit(limit)
      .lean<OrderRecord[]>()
      .exec();
  }

  /** Orders the kitchen works on for one outlet and day, grouped by window then token. */
  listForKitchen(
    outletId: string,
    serviceDate: string,
    statuses: OrderStatus[],
    slotId?: string,
  ): Promise<OrderRecord[]> {
    return OrderModel.find({
      outletId,
      serviceDate,
      status: { $in: statuses },
      ...(slotId ? { slotId } : {}),
    })
      .sort({ slotStartsAt: 1, tokenNumber: 1 })
      .limit(500)
      .lean<OrderRecord[]>()
      .exec();
  }

  findByToken(outletId: string, serviceDate: string, token: number): Promise<OrderRecord | null> {
    return OrderModel.findOne({ outletId, serviceDate, tokenNumber: token })
      .lean<OrderRecord>()
      .exec();
  }

  findByCodeHash(outletId: string, hash: string): Promise<OrderRecord | null> {
    return OrderModel.findOne({ outletId, pickupCodeHash: hash }).lean<OrderRecord>().exec();
  }

  /** Token numbers only, for the public screen. */
  async displayTokens(
    outletId: string,
    serviceDate: string,
  ): Promise<{ preparing: number[]; ready: number[] }> {
    const rows = await OrderModel.find({
      outletId,
      serviceDate,
      status: { $in: ['PREPARING', 'READY'] },
    })
      .select({ tokenNumber: 1, status: 1 })
      .sort({ tokenNumber: 1 })
      .lean<{ tokenNumber: number | null; status: string }[]>()
      .exec();
    const pick = (s: string) =>
      rows.filter((r) => r.status === s && r.tokenNumber !== null).map((r) => r.tokenNumber!);
    return { preparing: pick('PREPARING'), ready: pick('READY') };
  }

  /** First check-in wins; later ones change nothing. Only while the order is still active. */
  recordCheckIn(orderId: string, now: Date): Promise<OrderRecord | null> {
    return OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        checkInAt: null,
        status: { $in: ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'] },
      },
      { $set: { checkInAt: now }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<OrderRecord>()
      .exec();
  }

  /** Record that the counter payment was taken. Applies once, at the version the staff saw. */
  recordCounterPayment(
    orderId: string,
    expectedVersion: number,
    by: string,
    now: Date,
  ): Promise<OrderRecord | null> {
    return OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        version: expectedVersion,
        paymentMethod: 'PAY_AT_COUNTER',
        paymentStatus: 'PAY_AT_COUNTER',
        status: { $in: ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'] },
      },
      {
        $set: { paymentStatus: 'PAID_AT_COUNTER', paymentRecordedAt: now, paymentRecordedBy: by },
        $inc: { version: 1 },
      },
      { returnDocument: 'after' },
    )
      .lean<OrderRecord>()
      .exec();
  }

  /** READY orders whose pickup window ended before `cutoff`. Indexed on (status, slotEndsAt). */
  findNoShowCandidates(cutoff: Date, limit: number): Promise<OrderRecord[]> {
    return OrderModel.find({ status: 'READY', slotEndsAt: { $lte: cutoff } })
      .sort({ slotEndsAt: 1 })
      .limit(limit)
      .lean<OrderRecord[]>()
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
