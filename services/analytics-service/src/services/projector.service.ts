import { ORDER_EVENT_TYPES, type Message, type OrderSnapshot } from '@canteenq/contracts';
import { metrics } from '@canteenq/messaging';
import type { ClientSession, Model } from 'mongoose';
import { orderFactFrom, type OrderFactData } from '../domain/facts.js';
import {
  OrderFactModel,
  PaymentFactModel,
  ProjectionStateModel,
  SlotFactModel,
  type SlotFact,
} from '../models/facts.model.js';

export interface SlotSnapshot {
  slotId: string;
  outletId: string;
  serviceDate: string;
  capacity: number;
  held: number;
  booked: number;
  status: string;
  version: number;
}

export interface ApplyOptions {
  /** Labelled demo history. It never touches the projection-freshness record. */
  synthetic?: boolean;
  session?: ClientSession;
  /** The event's own time, to report how far behind the projection is. */
  occurredAt?: Date;
}

export type ApplyOutcome = 'applied' | 'stale' | 'ignored';

const isOrderEvent = (type: string): boolean =>
  (ORDER_EVENT_TYPES as readonly string[]).includes(type);

/**
 * A guarded upsert: write the fact only if the stored version is older. The comparison runs
 * inside the database as one atomic update, so an old or repeated event can neither overwrite a
 * newer one nor race it. Values are wrapped in `$literal`, so a menu item named "$x" stays text.
 */
async function guardedUpsert<T extends { version: number }>(
  model: Model<never>,
  key: Record<string, string>,
  fact: T,
  session: ClientSession | undefined,
): Promise<ApplyOutcome> {
  const set: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fact)) {
    set[field] = {
      $cond: [
        { $gte: [{ $ifNull: ['$version', -1] }, fact.version] },
        `$${field}`,
        { $literal: value },
      ],
    };
  }
  // `$version` missing (new document) is -1, so the first write always wins.
  const res = await model.updateOne(
    key as never,
    [{ $set: set }] as never,
    { upsert: true, updatePipeline: true, ...(session ? { session } : {}) } as never,
  );
  const wrote = res.upsertedCount > 0 || res.modifiedCount > 0;
  return wrote ? 'applied' : 'stale';
}

/**
 * Builds the analytics facts from owner events and snapshots (planning.md section 9). Idempotent
 * and order-independent: versions guard orders and slots, and payment amounts only ever move
 * forward, so redelivery, reordering and a rebuild over live data are all safe.
 */
export class ProjectorService {
  constructor(private readonly clock: () => Date = () => new Date()) {}

  async applyOrder(s: OrderSnapshot, o: ApplyOptions = {}): Promise<ApplyOutcome> {
    const fact: OrderFactData = orderFactFrom(s, o.synthetic ?? false, this.clock());
    return guardedUpsert(
      OrderFactModel as unknown as Model<never>,
      { orderId: s.orderId },
      fact,
      o.session,
    );
  }

  async applySlot(s: SlotSnapshot, o: ApplyOptions = {}): Promise<ApplyOutcome> {
    const fact: Omit<SlotFact, '_id'> = {
      slotId: s.slotId,
      outletId: s.outletId,
      serviceDate: s.serviceDate,
      capacity: s.capacity,
      held: s.held,
      booked: s.booked,
      status: s.status,
      version: s.version,
      synthetic: o.synthetic ?? false,
      appliedAt: this.clock(),
    };
    return guardedUpsert(
      SlotFactModel as unknown as Model<never>,
      { slotId: s.slotId },
      fact,
      o.session,
    );
  }

  /** A captured payment. Setting the same amount twice is the same fact. */
  async applyCaptured(
    p: {
      orderId: string;
      attemptId?: string | null;
      outletId?: string | null;
      amountPaise: number;
    },
    o: ApplyOptions = {},
  ): Promise<ApplyOutcome> {
    const res = await PaymentFactModel.updateOne(
      { orderId: p.orderId },
      {
        $set: {
          capturedPaise: p.amountPaise,
          attemptId: p.attemptId ?? null,
          ...(p.outletId ? { outletId: p.outletId } : {}),
          synthetic: o.synthetic ?? false,
          appliedAt: this.clock(),
        },
        $setOnInsert: { refundedPaise: 0 },
      },
      { upsert: true, ...(o.session ? { session: o.session } : {}) },
    );
    return res.upsertedCount > 0 || res.modifiedCount > 0 ? 'applied' : 'stale';
  }

  /** A refund. Amounts only grow, so a late or repeated refund event cannot lower the total. */
  async applyRefunded(
    p: { orderId: string; amountPaise: number },
    o: ApplyOptions = {},
  ): Promise<ApplyOutcome> {
    const res = await PaymentFactModel.updateOne(
      { orderId: p.orderId },
      {
        $max: { refundedPaise: p.amountPaise },
        $set: { appliedAt: this.clock() },
        $setOnInsert: { capturedPaise: 0, synthetic: o.synthetic ?? false },
      },
      { upsert: true, ...(o.session ? { session: o.session } : {}) },
    );
    return res.upsertedCount > 0 || res.modifiedCount > 0 ? 'applied' : 'stale';
  }

  /** Route one broker message to the right fact. Anything else is not for this projection. */
  async applyMessage(message: Message, o: ApplyOptions = {}): Promise<ApplyOutcome> {
    let outcome: ApplyOutcome = 'ignored';
    if (isOrderEvent(message.type) && 'orderId' in message.payload) {
      outcome = await this.applyOrder(message.payload as OrderSnapshot, o);
    } else if (message.type === 'slot.updated') {
      outcome = await this.applySlot(message.payload, o);
    } else if (message.type === 'payment.captured') {
      outcome = await this.applyCaptured(message.payload, o);
    } else if (message.type === 'payment.refunded') {
      outcome = await this.applyRefunded(message.payload, o);
    }
    if (outcome !== 'ignored' && !o.synthetic) {
      metrics.inc('analytics_events_total', { outcome, type: message.type });
      await this.noteApplied(message, outcome, o);
    }
    return outcome;
  }

  /** Record how fresh the projection is: when it last changed and how late that event was. */
  private async noteApplied(message: Message, outcome: ApplyOutcome, o: ApplyOptions) {
    const now = this.clock();
    const occurred = o.occurredAt ?? new Date(message.occurredAt);
    await ProjectionStateModel.updateOne(
      { _id: 'projection' },
      {
        $max: { lastEventOccurredAt: occurred },
        $set: {
          lastAppliedAt: now,
          lastProcessingDelayMs: Math.max(0, now.getTime() - occurred.getTime()),
        },
        $inc: outcome === 'applied' ? { applied: 1 } : { staleIgnored: 1 },
      },
      { upsert: true, ...(o.session ? { session: o.session } : {}) },
    );
  }
}
