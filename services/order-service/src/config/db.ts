import { connectMongo, disconnectMongo } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';

/** Connect with startup retries and verify the node supports transactions. */
export async function initDb(uri: string, logger: Logger): Promise<void> {
  await connectMongo(uri, logger);
}

export { disconnectMongo };
