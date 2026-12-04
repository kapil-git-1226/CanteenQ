/**
 * `npm run analytics:explain` (against the database in Compose, after `npm run seed:analytics`)
 *
 * Prints MongoDB's own `explain("executionStats")` for the dashboard's queries with and without
 * their supporting index, so the effect of an index is a measurement and not a claim. A forced
 * collection scan stands for "no index" and a hint for "with it", so the database is never changed.
 * Numbers vary with data size and hardware: record them with that context (docs/performance.md).
 */
import mongoose from 'mongoose';
import { z } from 'zod';
import { ensureIndexes } from '../db/indexes.js';
import { OrderFactModel, SlotFactModel } from '../models/facts.model.js';
import {
  dailyMoneyPipeline,
  topItemsPipeline,
  type Filter,
} from '../repositories/analytics.repository.js';

const env = z.object({ MONGODB_URI: z.string().startsWith('mongodb') }).parse(process.env);

interface Stats {
  stage: string;
  docsExamined: number;
  keysExamined: number;
  returned: number;
  millis: number;
}

/** Find the first `executionStats` anywhere in an explain result (its place varies by pipeline). */
function findStats(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  const o = node as Record<string, unknown>;
  if (o['executionStats'] && typeof o['executionStats'] === 'object') {
    return o as Record<string, unknown>;
  }
  for (const v of Object.values(o)) {
    const hit = findStats(v);
    if (hit) return hit;
  }
  return null;
}

/** The deepest input stage of the winning plan: IXSCAN or COLLSCAN. */
function scanStage(plan: unknown): string {
  const root = (plan as { queryPlan?: unknown } | undefined)?.queryPlan ?? plan;
  let p = root as { stage?: string; inputStage?: unknown; inputStages?: unknown[] } | undefined;
  while (p && (p.inputStage || p.inputStages?.length)) {
    p = (p.inputStage ?? p.inputStages?.[0]) as typeof p;
  }
  return p?.stage ?? 'unknown';
}

async function explain(collection: string, pipeline: unknown[], hint: unknown): Promise<Stats> {
  const db = mongoose.connection.db!;
  const res = await db.command({
    explain: { aggregate: collection, pipeline, cursor: {}, hint },
    verbosity: 'executionStats',
  });
  const holder = findStats(res);
  const es = (holder?.['executionStats'] ?? {}) as Record<string, number>;
  const plan = (holder?.['queryPlanner'] as { winningPlan?: unknown } | undefined)?.winningPlan;
  return {
    stage: scanStage(plan),
    docsExamined: es['totalDocsExamined'] ?? 0,
    keysExamined: es['totalKeysExamined'] ?? 0,
    returned: es['nReturned'] ?? 0,
    millis: es['executionTimeMillis'] ?? 0,
  };
}

async function main(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  try {
    await ensureIndexes();
    const range = await OrderFactModel.aggregate<{ _id: null; from: string; to: string }>([
      { $group: { _id: null, from: { $min: '$serviceDate' }, to: { $max: '$serviceDate' } } },
    ]);
    if (!range[0]) throw new Error('no facts: run `npm run seed:analytics` first');
    const sample = await OrderFactModel.findOne().select({ outletId: 1 }).lean();
    const f: Filter = {
      outletId: sample?.outletId,
      from: range[0].from,
      to: range[0].to,
      data: 'all',
    };
    const total = await OrderFactModel.countDocuments();
    process.stdout.write(
      `dataset: ${total} order facts, outlet ${f.outletId}, ${f.from}..${f.to}\n\n`,
    );

    // The dashboard's default windows are short, so measure a week as well as the whole dataset.
    const lastWeek: Filter = {
      ...f,
      from: new Date(Date.parse(f.to + 'T00:00:00Z') - 6 * 86_400_000).toISOString().slice(0, 10),
    };
    const cases = [
      {
        label: 'daily orders and money (overview)',
        collection: 'orderFacts',
        model: OrderFactModel,
        index: 'outlet_date_status',
        pipeline: dailyMoneyPipeline(f),
      },
      {
        label: 'top items by units',
        collection: 'orderFacts',
        model: OrderFactModel,
        index: 'outlet_date_status',
        pipeline: topItemsPipeline(f, 10),
      },
      {
        label: 'top items, last 7 days',
        collection: 'orderFacts',
        model: OrderFactModel,
        index: 'outlet_date_status',
        pipeline: topItemsPipeline(lastWeek, 10),
      },
      {
        label: 'slot utilization',
        collection: 'slotFacts',
        model: SlotFactModel,
        index: 'outlet_date',
        pipeline: [
          {
            $match: {
              outletId: f.outletId,
              serviceDate: { $gte: f.from, $lte: f.to },
            },
          },
          { $group: { _id: null, booked: { $sum: '$booked' }, capacity: { $sum: '$capacity' } } },
        ],
      },
    ];

    for (const c of cases) {
      const spec = (await c.model.collection.indexes()).find((i) => i.name === c.index);
      if (!spec) throw new Error('index ' + c.index + ' missing on ' + c.collection);
      // A forced collection scan stands for "no index", and a hint for "with it", so the database
      // is never altered to take the measurement.
      const before = await explain(c.collection, c.pipeline, { $natural: 1 });
      const after = await explain(c.collection, c.pipeline, c.index);
      const row = (s: Stats) =>
        `${s.stage.padEnd(8)} docsExamined=${String(s.docsExamined).padStart(6)} keysExamined=${String(s.keysExamined).padStart(6)} returned=${String(s.returned).padStart(5)} time=${s.millis}ms`;
      process.stdout.write(
        `${c.label}\n  index ${c.index} ${JSON.stringify(spec.key)}\n  without (collection scan): ${row(before)}\n  with the index:            ${row(after)}\n\n`,
      );
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`explain failed: ${String(err)}\n`);
  process.exit(1);
});
