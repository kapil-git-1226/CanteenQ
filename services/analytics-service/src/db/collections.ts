import type { InboxRecord } from '@canteenq/messaging';
import { inboxCollection as inboxCollectionOf } from '@canteenq/messaging';
import type { Collection } from 'mongodb';
import mongoose from 'mongoose';

/** Handles resolve lazily: routes are built before MongoDB connects ("listen first"). */
export function inboxCollection(): Collection<InboxRecord> {
  return new Proxy({} as Collection<InboxRecord>, {
    get(_target, prop) {
      const d = mongoose.connection.db;
      if (!d) throw new Error('mongodb not connected');
      const real = inboxCollectionOf(d) as unknown as Record<string | symbol, unknown>;
      const value = real[prop];
      return typeof value === 'function' ? value.bind(real) : value;
    },
  });
}
