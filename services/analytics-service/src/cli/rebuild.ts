/**
 * `docker compose exec analytics-service node dist/cli/rebuild.js [--reset] [--resume]`
 *
 * Rebuilds the analytics projection from the owners' paginated snapshots (planning section 9).
 * Safe beside the running consumer: every write is version-guarded. `--reset` first removes the
 * real facts (the labelled demo history stays), `--resume` continues an interrupted run.
 */
import { loadPrivateKeyFile } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import mongoose from 'mongoose';
import { loadEnv } from '../config/env.js';
import { ensureIndexes } from '../db/indexes.js';
import { createAnalyticsServices } from '../services/container.js';
import { HttpSnapshotSource, RebuildService } from '../services/rebuild.service.js';

const env = loadEnv();
const logger = createLogger({ service: 'analytics-rebuild', level: 'info' });

async function main(): Promise<void> {
  const { ORDER_URL, SLOT_URL, PAYMENT_URL, SERVICE_PRIVATE_KEY_PATH } = env;
  if (!ORDER_URL || !SLOT_URL || !PAYMENT_URL || !SERVICE_PRIVATE_KEY_PATH) {
    throw new Error('rebuild needs ORDER_URL, SLOT_URL, PAYMENT_URL and SERVICE_PRIVATE_KEY_PATH');
  }
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();
    const { projector } = createAnalyticsServices(env.DEFAULT_RANGE_DAYS);
    const source = new HttpSnapshotSource({
      urls: { order: ORDER_URL, slot: SLOT_URL, payment: PAYMENT_URL },
      privateKey: await loadPrivateKeyFile(SERVICE_PRIVATE_KEY_PATH),
      issuer: 'analytics-service',
    });
    const report = await new RebuildService(source, projector).run({
      reset: process.argv.includes('--reset'),
      resume: process.argv.includes('--resume'),
      ...(process.argv.includes('--outlet')
        ? { outletId: process.argv[process.argv.indexOf('--outlet') + 1] as string }
        : {}),
    });
    logger.info({ report }, 'rebuild finished');
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`rebuild failed: ${String(err)}\n`);
  process.exit(1);
});
