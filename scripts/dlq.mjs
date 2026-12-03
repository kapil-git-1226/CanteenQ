#!/usr/bin/env node
/**
 * Dead-letter queue tooling. Needs the built packages (`npm run build:packages`), the generated
 * `.env` and a running RabbitMQ and MongoDB (loopback ports from Compose).
 *
 *   node scripts/dlq.mjs depth
 *   node scripts/dlq.mjs list   <queue> [--limit 50]
 *   node scripts/dlq.mjs replay <queue> --actor <who> [--id <messageId>] [--limit 100]
 *
 * `replay` puts messages back on their queue with the SAME message id (so consumers still
 * deduplicate), and writes one audit document per message into the owning service's database
 * (collection `dlqAudit`). It does not decide whether replay is safe: read
 * docs/runbooks/dlq-replay.md first, and never replay payment side effects blindly.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUEUES, SERVICES } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import { BrokerConnection, dlqDepth, listDlq, replayDlq } from '@canteenq/messaging';
import { MongoClient } from 'mongodb';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.env');
if (!existsSync(envPath)) {
  console.error('.env missing. Run `npm run env:init` first.');
  process.exit(1);
}
const env = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);

const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const rabbitUrl = () =>
  `amqp://${encodeURIComponent(env.RABBITMQ_ADMIN_USER)}:${encodeURIComponent(env.RABBITMQ_ADMIN_PASSWORD)}@127.0.0.1:5672/${encodeURIComponent(env.RABBITMQ_VHOST)}`;

/** `slot.commands.v1` is owned by the slot service, `order.events.v1` by the order service. */
function ownerOf(queue) {
  const key = queue.split('.')[0];
  const database = SERVICES[key]?.database;
  if (!database) throw new Error(`cannot tell which service owns queue "${queue}"`);
  return { key, database };
}

function mongoUri(key, database) {
  const user = encodeURIComponent(env[`MONGO_${key.toUpperCase()}_USER`]);
  const pass = encodeURIComponent(env[`MONGO_${key.toUpperCase()}_PASSWORD`]);
  return `mongodb://${user}:${pass}@127.0.0.1:27017/${database}?authSource=${database}&directConnection=true`;
}

const queues = Object.values(QUEUES).filter((q) => typeof q === 'string');

async function main() {
  const logger = createLogger({ service: 'dlq-cli', level: 'warn' });
  const conn = new BrokerConnection({ url: rabbitUrl(), logger });
  await conn.start();
  try {
    if (command === 'depth') {
      for (const q of queues) console.log(`${q}.dlq`, await dlqDepth(conn, q));
      return;
    }
    const queue = args[1];
    if (!queue || !queues.includes(queue)) {
      throw new Error(`unknown queue. Known: ${queues.join(', ')}`);
    }
    if (command === 'list') {
      const rows = await listDlq(conn, queue, Number(flag('limit') ?? 50));
      console.table(rows);
      console.log(`${rows.length} message(s) shown`);
      return;
    }
    if (command === 'replay') {
      const actor = flag('actor');
      if (!actor) throw new Error('--actor <who> is required so the replay can be audited');
      const { key, database } = ownerOf(queue);
      const client = new MongoClient(mongoUri(key, database));
      await client.connect();
      try {
        const audit = client.db(database).collection('dlqAudit');
        const result = await replayDlq(conn, {
          queue,
          actor,
          ...(flag('id') ? { messageId: flag('id') } : {}),
          limit: Number(flag('limit') ?? 100),
          audit: async (entry) => {
            await audit.insertOne({ ...entry });
          },
        });
        console.log(
          `replayed ${result.replayed.length}, left in DLQ ${result.kept}, failed ${result.failed}`,
        );
        for (const r of result.replayed) console.log(' ', r.messageId, r.type ?? '');
      } finally {
        await client.close();
      }
      return;
    }
    throw new Error(
      'usage: dlq.mjs depth | list <queue> | replay <queue> --actor <who> [--id <id>]',
    );
  } finally {
    await conn.close();
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
