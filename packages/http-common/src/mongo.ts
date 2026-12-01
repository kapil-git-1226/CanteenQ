import type { Logger } from '@canteenq/logger';
import { maskUri } from '@canteenq/logger';
import mongoose from 'mongoose';
import type { ReadinessCheck } from './health.js';
import { retryWithBackoff } from './retry.js';

/**
 * Connect to MongoDB with startup retries, then verify the node is a writable replica-set primary
 * (local transactions require it). Compose health dependencies are not a substitute for this.
 */
export async function connectMongo(uri: string, logger: Logger): Promise<typeof mongoose> {
  await retryWithBackoff(
    async () => {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 3_000, autoIndex: false });
      await verifyTransactionSupport();
    },
    { name: `mongodb (${maskUri(uri)})`, logger },
  );
  logger.info('mongodb connected, transactions supported');
  return mongoose;
}

/** Throws unless the connected node is a writable primary of a replica set. */
export async function verifyTransactionSupport(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('mongodb not connected');
  const hello = (await db.admin().command({ hello: 1 })) as {
    setName?: string;
    isWritablePrimary?: boolean;
  };
  if (!hello.setName) throw new Error('mongodb is not a replica set; transactions unavailable');
  if (!hello.isWritablePrimary) throw new Error('mongodb has no writable primary yet');
}

export const mongoReadinessCheck: ReadinessCheck = {
  name: 'mongodb',
  check: verifyTransactionSupport,
};

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}
