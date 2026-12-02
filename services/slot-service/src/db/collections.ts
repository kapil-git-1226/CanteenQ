import type { InboxRecord, OutboxRecord } from '@canteenq/messaging';
import {
  inboxCollection as inboxCollectionOf,
  outboxCollection as outboxCollectionOf,
} from '@canteenq/messaging';
import type { Collection, Document } from 'mongodb';
import mongoose from 'mongoose';

/**
 * The outbox/inbox helpers use the native driver's `Collection`; Mongoose shares the same
 * connection, so one `mongoose.startSession()` session works for both. Routes are composed before
 * MongoDB connects ("listen first"), so these handles resolve `mongoose.connection.db` lazily, on
 * each property access, instead of at construction time.
 */
function db() {
  const d = mongoose.connection.db;
  if (!d) throw new Error('mongodb not connected');
  return d;
}

function lazyCollection<T extends Document>(
  resolve: (d: ReturnType<typeof db>) => Collection<T>,
): Collection<T> {
  return new Proxy({} as Collection<T>, {
    get(_target, prop) {
      const real = resolve(db()) as unknown as Record<string | symbol, unknown>;
      const value = real[prop];
      return typeof value === 'function' ? value.bind(real) : value;
    },
  });
}

export function outboxCollection(): Collection<OutboxRecord> {
  return lazyCollection((d) => outboxCollectionOf(d));
}

export function inboxCollection(): Collection<InboxRecord> {
  return lazyCollection((d) => inboxCollectionOf(d));
}
