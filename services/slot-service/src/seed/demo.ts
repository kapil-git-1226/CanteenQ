/**
 * Demo slots for local development: gives the seeded `main-canteen` outlet (see the catalog seed)
 * a schedule and generates today's and tomorrow's pickup windows. Idempotent: running it again
 * creates nothing new. Refuses to run in production.
 *
 * It writes the outlet projection directly (same hours as the catalog seed) because the catalog
 * seed inserts the outlet without emitting an `outlet.updated` event. In a running stack the
 * projection is refreshed from the catalog whenever the outlet changes.
 */
import { OUTLET_MAIN_ID } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import mongoose from 'mongoose';
import { z } from 'zod';
import type { SlotContext } from '../config/context.js';
import { ensureIndexes } from '../db/indexes.js';
import { createSlotServices } from '../services/container.js';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    MONGODB_URI: z.string().startsWith('mongodb'),
  })
  .parse(process.env);

if (env.NODE_ENV === 'production') {
  process.stderr.write('seed:demo refuses to run when NODE_ENV=production\n');
  process.exit(1);
}

const logger = createLogger({ service: 'slot-service-seed', level: 'warn' });

async function main(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();
    // Only the repositories and schedule service are used; no catalog or broker is needed.
    const ctx = { outlets: { fetchOutlet: async () => null } } as unknown as SlotContext;
    const services = createSlotServices(ctx, logger);

    const applied = await services.configRepo.applyProjection({
      outletId: OUTLET_MAIN_ID,
      openTime: '08:00',
      closeTime: '20:00',
      timezone: 'Asia/Kolkata',
      active: true,
      configVersion: 1,
    });
    const result = await services.schedule.generate(OUTLET_MAIN_ID, 2);
    process.stdout.write(
      `slot seed: projection ${applied}, generated ${result.created} new slot(s) ` +
        `(${result.existing} already existed) for ${result.dates.join(', ')}\n`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`slot seed failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
