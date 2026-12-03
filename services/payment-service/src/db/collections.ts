import type { InboxRecord, OutboxRecord } from '@canteenq/messaging';
import {
  inboxCollection as inboxCollectionOf,
  outboxCollection as outboxCollectionOf,
} from '@canteenq/messaging';
import type { Collection, Document } from 'mongodb';
import mongoose from 'mongoose';

function db() {
  const d = mongoose.connection.db;
  if (!d) throw new Error('mongodb not connected');
  return d;
}

/** Routes are built before MongoDB connects ("listen first"), so handles resolve lazily. */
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
