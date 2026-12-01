import type { Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import type { ClientSession, Collection, Db } from 'mongodb';
import type { BrokerConnection } from './connection.js';
import { publishConfirmed } from './publisher.js';

export interface OutboxRecord {
  eventId: string;
  type: string;
  exchange: string;
  routingKey: string;
  payload: Message;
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
  await c.insertOne(
    {
      eventId: message.messageId,
      type: message.type,
      exchange: route.exchange,
      routingKey: route.routingKey,
      payload: message,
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
    if (this.running || !this.o.connection.isConnected) return 0;
    this.running = true;
    try {
      const now = (this.o.clock ?? (() => new Date()))();
      const batch = await leaseDue(
        this.o.collection,
        now,
        this.o.batchSize ?? 20,
        this.o.leaseMs ?? 30_000,
      );
      let published = 0;
      for (const rec of batch) {
        try {
          await publishConfirmed(this.o.connection, rec.payload, {
            exchange: rec.exchange,
            routingKey: rec.routingKey,
          });
          if (await markPublished(this.o.collection, rec, new Date())) published++;
        } catch (err) {
          await markFailed(this.o.collection, rec, (err as Error).message, new Date());
        }
      }
      return published;
    } finally {
      this.running = false;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
