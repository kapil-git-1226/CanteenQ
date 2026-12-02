import type { InboxRecord, OutboxRecord } from '@canteenq/messaging';
import {
  inboxCollection as inboxCollectionOf,
  outboxCollection as outboxCollectionOf,
} from '@canteenq/messaging';
import type { Collection, Document } from 'mongodb';
import mongoose from 'mongoose';

/**
 * The outbox/inbox packages operate on the native MongoDB driver's `Collection`, while the rest of
 * this service uses Mongoose. Mongoose exposes the same underlying driver connection, so a single
 * `mongoose.startSession()` session is valid for both.
 *
 * Routes are composed (`createCatalogModule`) before the server connects to MongoDB (so
 * `/health/live` can answer immediately; planning.md section 11 "listen first"), so the handles
 * returned here must not resolve `mongoose.connection.db` until a real operation is invoked, not
 * at construction time. The Proxy below defers that lookup to each property access.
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
