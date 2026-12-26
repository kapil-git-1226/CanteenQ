import { EXCHANGES, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import type { ClientSession, Collection, Db } from 'mongodb';
import type { BrokerConnection } from './connection.js';
import { metrics } from './metrics.js';
import { UnroutableMessageError, publishConfirmed } from './publisher.js';
import { currentTraceparent, traceDelivery } from './tracing.js';

export interface OutboxRecord {
  eventId: string;
  type: string;
  exchange: string;
  routingKey: string;
  payload: Message;
  traceparent?: string;
  state: 'PENDING' | 'PUBLISHED';
  attempts: number;
  nextAttemptAt: Date;
  leaseUntil: Date | null;
  /** Fencing token: incremented on every lease; only the latest holder may mark the record sent. */
  leaseVersion: number;
  lastError?: string;
  createdAt: Date;
  publishedAt: Date | null;
}

export function outboxCollection(db: Db, name = 'outbox'): Collection<OutboxRecord> {
  return db.collection<OutboxRecord>(name);
}

/** Explicit index creation (call at startup/migration; autoIndex is off). */
export async function ensureOutboxIndexes(c: Collection<OutboxRecord>): Promise<void> {
  await c.createIndex({ eventId: 1 }, { unique: true, name: 'eventId_unique' });
  await c.createIndex({ state: 1, nextAttemptAt: 1 }, { name: 'pending_due' });
}

/**
 * Insert an outbox record. Pass the same `session` as the domain write so both commit atomically.
 */
export async function enqueueOutbox(
  c: Collection<OutboxRecord>,
  message: Message,
  route: { exchange: string; routingKey: string },
  session?: ClientSession,
  now: Date = new Date(),
): Promise<void> {
  const traceparent = currentTraceparent();
  await c.insertOne(
    {
      eventId: message.messageId,
      type: message.type,
      exchange: route.exchange,
      routingKey: route.routingKey,
      payload: message,
      ...(traceparent ? { traceparent } : {}),
      state: 'PENDING',
      attempts: 0,
      nextAttemptAt: now,
      leaseUntil: null,
      leaseVersion: 0,
      createdAt: now,
      publishedAt: null,
    },
    { session },
  );
}

/** Capped exponential retry delay for failed publishes (record stays PENDING, never dropped). */
export function outboxRetryDelayMs(attempts: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(0, attempts - 1));
}

/** Atomically lease up to `limit` due records. Lease expiry alone is not exclusivity: see fencing. */
export async function leaseDue(
  c: Collection<OutboxRecord>,
  now: Date,
  limit: number,
  leaseMs: number,
): Promise<OutboxRecord[]> {
  const leased: OutboxRecord[] = [];
  for (let i = 0; i < limit; i++) {
    const doc = await c.findOneAndUpdate(
      {
        state: 'PENDING',
        nextAttemptAt: { $lte: now },
        $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
      },
      { $set: { leaseUntil: new Date(now.getTime() + leaseMs) }, $inc: { leaseVersion: 1 } },
      { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
    );
    if (!doc) break;
    leased.push(doc);
  }
  return leased;
}

/** Mark published only if the caller still holds the latest lease. Returns false if fenced out. */
export async function markPublished(
  c: Collection<OutboxRecord>,
  rec: OutboxRecord,
  now: Date,
): Promise<boolean> {
  const r = await c.updateOne(
    { eventId: rec.eventId, state: 'PENDING', leaseVersion: rec.leaseVersion },
    { $set: { state: 'PUBLISHED', publishedAt: now, leaseUntil: null } },
  );
  return r.modifiedCount === 1;
}

export async function markFailed(
  c: Collection<OutboxRecord>,
  rec: OutboxRecord,
  err: string,
  now: Date,
): Promise<void> {
  const attempts = rec.attempts + 1;
  await c.updateOne(
    { eventId: rec.eventId, state: 'PENDING', leaseVersion: rec.leaseVersion },
    {
      $set: {
        attempts,
        lastError: err.slice(0, 500),
        leaseUntil: null,
        nextAttemptAt: new Date(now.getTime() + outboxRetryDelayMs(attempts)),
      },
    },
  );
}

/** Age (ms) of the oldest unpublished record, or 0. Feeds readiness and backlog admission. */
export async function oldestPendingAgeMs(
  c: Collection<OutboxRecord>,
  now: Date = new Date(),
): Promise<number> {
  const oldest = await c.find({ state: 'PENDING' }).sort({ createdAt: 1 }).limit(1).next();
  return oldest ? Math.max(0, now.getTime() - oldest.createdAt.getTime()) : 0;
}

export async function pendingCount(c: Collection<OutboxRecord>): Promise<number> {
  return c.countDocuments({ state: 'PENDING' });
}

/** Refresh the backlog gauges (pending count and oldest pending age in seconds). */
export async function recordOutboxGauges(
  c: Collection<OutboxRecord>,
  now: Date = new Date(),
): Promise<{ pending: number; oldestAgeMs: number }> {
  const [pending, oldestAgeMs] = await Promise.all([pendingCount(c), oldestPendingAgeMs(c, now)]);
  metrics.set('outbox_pending', pending);
  metrics.set('outbox_oldest_pending_age_seconds', Math.round(oldestAgeMs / 1000));
  return { pending, oldestAgeMs };
}

export interface RelayOptions {
  collection: Collection<OutboxRecord>;
  connection: BrokerConnection;
  logger: Logger;
  batchSize?: number;
  leaseMs?: number;
  intervalMs?: number;
  clock?: () => Date;
}

/**
 * Leased outbox relay. Publishes with broker confirms and marks records sent only after the
 * confirm. A crash between publish and mark causes a duplicate, which consumer inboxes absorb.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopped = false;

  constructor(private readonly o: RelayOptions) {}

  start(): void {
    const interval = this.o.intervalMs ?? 500;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (err) {
        this.o.logger.error({ err: (err as Error).message }, 'outbox relay tick failed');
      }
      if (!this.stopped) this.timer = setTimeout(() => void loop(), interval);
    };
    void loop();
  }

  /** Process one batch. Returns the number of records published. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const now = (this.o.clock ?? (() => new Date()))();
      if (!this.o.connection.isConnected) {
        await this.refreshGauges(now);
        return 0;
      }
      const batch = await leaseDue(
        this.o.collection,
        now,
        this.o.batchSize ?? 20,
        this.o.leaseMs ?? 30_000,
      );
      let published = 0;
      for (const rec of batch) {
        try {
          await traceDelivery('publish', rec.type, rec.traceparent, () => {
            const traceparent = currentTraceparent();
            return publishConfirmed(this.o.connection, rec.payload, {
              exchange: rec.exchange,
              routingKey: rec.routingKey,
              ...(traceparent ? { headers: { traceparent } } : {}),
            });
          });
          if (await markPublished(this.o.collection, rec, new Date())) {
            published++;
            recordBusinessMetrics(rec.payload);
          }
          metrics.inc('outbox_published_total');
        } catch (err) {
          // A domain event nobody subscribes to yet (no notification or analytics queue exists
          // until later phases) is a normal outcome, not a failure. Retrying it forever would
          // pile up pending rows and trip backlog admission. Commands are different: an
          // unroutable command means its owner is missing, so it stays pending and is retried.
          if (err instanceof UnroutableMessageError && rec.exchange === EXCHANGES.events) {
            metrics.inc('outbox_unrouted_events_total', { type: rec.type });
            if (await markPublished(this.o.collection, rec, new Date())) published++;
            continue;
          }
          metrics.inc('outbox_publish_failed_total');
          await markFailed(this.o.collection, rec, (err as Error).message, new Date());
        }
      }
      await this.refreshGauges(now);
      return published;
    } finally {
      this.running = false;
    }
  }

  private lastGaugeAt = 0;

  /** Keep the backlog gauges fresh without querying on every tick. */
  private async refreshGauges(now: Date): Promise<void> {
    if (now.getTime() - this.lastGaugeAt < 5_000) return;
    this.lastGaugeAt = now.getTime();
    try {
      await recordOutboxGauges(this.o.collection, now);
    } catch {
      /* gauges are best effort */
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

function recordBusinessMetrics(message: Message): void {
  if (
    message.type === 'slot.reservation_failed' ||
    message.type === 'inventory.reservation_failed'
  ) {
    metrics.inc('reservation_conflicts_total', { type: message.type });
  }
  if (message.type === 'order.confirmed' || message.type === 'order.failed') {
    const { createdAt, history } = message.payload;
    const settledAt = history?.at(-1)?.at;
    const labels = { outcome: message.type === 'order.confirmed' ? 'placed' : 'failed' };
    metrics.inc('checkout_settled_total', labels);
    if (createdAt && settledAt) {
      const duration = (Date.parse(settledAt) - Date.parse(createdAt)) / 1000;
      if (Number.isFinite(duration) && duration >= 0) {
        metrics.inc('checkout_settlement_duration_seconds_total', labels, duration);
        metrics.inc('checkout_settlement_duration_samples_total', labels);
      }
    }
  }
}
