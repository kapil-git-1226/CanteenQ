import type { InboxRecord } from '@canteenq/messaging';
import { inboxCollection as inboxCollectionOf } from '@canteenq/messaging';
import type { Collection, Document } from 'mongodb';
import mongoose from 'mongoose';

/**
 * Native-driver handles on Mongoose's connection, so one session covers Mongoose models and the
 * inbox. Resolved lazily because routes are composed before MongoDB connects.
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

export function inboxCollection(): Collection<InboxRecord> {
  return lazyCollection((d) => inboxCollectionOf(d));
}

export interface NoShowLogRecord {
  /** One row per order: a second `order.no_show` for the same order can never count twice. */
  orderId: string;
  userId: string;
  recordedAt: Date;
}

export function noShowLogCollection(): Collection<NoShowLogRecord> {
  return lazyCollection((d) => d.collection<NoShowLogRecord>('noShowLog'));
}
