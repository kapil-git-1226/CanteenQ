/**
 * `npm run seed:analytics [-- --days 30 --outlet main-canteen --seed 7]`
 *
 * Generates labelled SYNTHETIC history and projects it through the same code as real events
 * (planning section 9). Every fact it creates is flagged `synthetic` and the dashboard says so.
 * Idempotent: the previous synthetic facts are removed first, and the same seed gives the same
 * history. Real facts are never touched. Refuses to run in production.
 */
import { OUTLET_MAIN_ID } from '@canteenq/contracts';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ensureIndexes } from '../db/indexes.js';
import { syntheticMessages } from '../domain/synthetic.js';
import { localDate } from '../services/analytics.service.js';
import { OrderFactModel, PaymentFactModel, SlotFactModel } from '../models/facts.model.js';
import { ProjectorService } from '../services/projector.service.js';

const env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    MONGODB_URI: z.string().startsWith('mongodb'),
  })
  .parse(process.env);

if (env.NODE_ENV === 'production') {
  process.stderr.write('seed:analytics refuses to run when NODE_ENV=production\n');
  process.exit(1);
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function main(): Promise<void> {
  const days = Math.min(92, Math.max(1, Number(arg('days', '30'))));
  const outletId = arg('outlet', OUTLET_MAIN_ID);
  const seed = Number(arg('seed', '7'));
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();
    await Promise.all([
      OrderFactModel.deleteMany({ synthetic: true }),
      SlotFactModel.deleteMany({ synthetic: true }),
      PaymentFactModel.deleteMany({ synthetic: true }),
    ]);
    // History ends yesterday, so it never looks like today's live service.
    const yesterday = new Date(Date.now() - 86_400_000);
    const messages = syntheticMessages({
      outletId,
      days,
      endDate: localDate(yesterday),
      seed,
    });
    const projector = new ProjectorService();
    for (const m of messages) await projector.applyMessage(m, { synthetic: true });
    const orders = await OrderFactModel.countDocuments({ synthetic: true });
    process.stdout.write(
      `analytics seed: ${messages.length} synthetic events projected, ${orders} synthetic order facts ` +
        `for ${outletId} over ${days} days (labelled as demo data)\n`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`seed:analytics failed: ${String(err)}\n`);
  process.exit(1);
});
