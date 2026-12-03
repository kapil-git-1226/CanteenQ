import type { ClientSession, Collection, Db, MongoClient } from 'mongodb';
import { metrics } from './metrics.js';

export interface InboxRecord {
  consumerName: string;
  messageId: string;
  state: 'DONE';
  processedAt: Date;
  result?: string;
}

export function inboxCollection(db: Db, name = 'inbox'): Collection<InboxRecord> {
  return db.collection<InboxRecord>(name);
}

export async function ensureInboxIndexes(c: Collection<InboxRecord>): Promise<void> {
  await c.createIndex(
    { consumerName: 1, messageId: 1 },
    { unique: true, name: 'consumer_message_unique' },
  );
}

const DUPLICATE_KEY = 11000;
const isDuplicateKey = (e: unknown): boolean =>
  (e as { code?: number } | null)?.code === DUPLICATE_KEY;

export type InboxOutcome<T> = { duplicate: true } | { duplicate: false; value: T };

/**
 * Run `work` at most once per (consumerName, messageId). The inbox insert and the domain/outbox
 * writes in `work` share one transaction. A duplicate-key race aborts the transaction, so the
 * result is reread outside it (planning.md section 4). `work` must not perform external I/O.
 */
export async function processOnce<T>(
  client: MongoClient,
  inbox: Collection<InboxRecord>,
  consumerName: string,
  messageId: string,
  work: (session: ClientSession) => Promise<T>,
): Promise<InboxOutcome<T>> {
  if (await inbox.findOne({ consumerName, messageId }, { projection: { _id: 1 } })) {
    metrics.inc('inbox_duplicates_total', { consumer: consumerName });
    return { duplicate: true };
  }
  const session = client.startSession();
  try {
    let value!: T;
    await session.withTransaction(async () => {
      await inbox.insertOne(
        { consumerName, messageId, state: 'DONE', processedAt: new Date() },
        { session },
      );
      value = await work(session);
    });
    return { duplicate: false, value };
  } catch (err) {
    if (isDuplicateKey(err)) {
      metrics.inc('inbox_duplicates_total', { consumer: consumerName });
      return { duplicate: true };
    }
    throw err;
  } finally {
    await session.endSession();
  }
}
