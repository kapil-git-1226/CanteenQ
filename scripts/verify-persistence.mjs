#!/usr/bin/env node
/**
 * Proves MongoDB and RabbitMQ data survive a container restart (Phase 0 DoD).
 * Writes a Mongo document and a durable, persistent RabbitMQ message, restarts both containers,
 * then checks both are still there. Touches only throwaway `phase0_persistence` objects.
 *
 * Disposable-environment safe: uses `docker compose restart` (never `down -v`).
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from 'amqplib';
import { MongoClient } from 'mongodb';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(root, '.env');
if (!existsSync(envFile)) throw new Error('.env missing: run `npm run env:init`');
const env = Object.fromEntries(
  readFileSync(envFile, 'utf8')
    .split(/\r?\n/)
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);

const mongoUri = `mongodb://${env.MONGO_CATALOG_USER}:${env.MONGO_CATALOG_PASSWORD}@127.0.0.1:27017/canteenq_catalog?authSource=canteenq_catalog&directConnection=true`;
const rabbitUrl = `amqp://${env.RABBITMQ_ADMIN_USER}:${env.RABBITMQ_ADMIN_PASSWORD}@127.0.0.1:5672/${env.RABBITMQ_VHOST}`;
const QUEUE = 'phase0.persistence.probe';
const token = `probe-${Date.now()}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(label, fn, timeoutMs = 180_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(2_000);
    }
  }
  throw new Error(`${label} not ready after ${timeoutMs}ms: ${last?.message}`);
}

async function mongoWrite() {
  const c = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  await c.connect();
  try {
    await c.db('canteenq_catalog').collection('phase0_persistence').insertOne({ token });
  } finally {
    await c.close();
  }
}
async function mongoRead() {
  const c = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  await c.connect();
  try {
    const col = c.db('canteenq_catalog').collection('phase0_persistence');
    const doc = await col.findOne({ token });
    await col.drop();
    return doc !== null;
  } finally {
    await c.close();
  }
}
async function rabbitWrite() {
  const model = await connect(rabbitUrl);
  const ch = await model.createConfirmChannel();
  await ch.assertQueue(QUEUE, { durable: true });
  await new Promise((res, rej) =>
    ch.sendToQueue(QUEUE, Buffer.from(token), { persistent: true }, (e) => (e ? rej(e) : res())),
  );
  await ch.close();
  await model.close();
}
async function rabbitRead() {
  const model = await connect(rabbitUrl);
  const ch = await model.createChannel();
  const msg = await ch.get(QUEUE, { noAck: true });
  await ch.deleteQueue(QUEUE);
  await ch.close();
  await model.close();
  return msg !== false && msg.content.toString() === token;
}

console.log('1/4 writing probe data to MongoDB and RabbitMQ');
await waitFor('mongodb', mongoWrite, 60_000);
await waitFor('rabbitmq', rabbitWrite, 60_000);

console.log('2/4 restarting mongodb and rabbitmq containers');
execSync('docker compose restart mongodb rabbitmq', { cwd: root, stdio: 'inherit' });

console.log('3/4 waiting for both to come back');
const mongoOk = await waitFor('mongodb', mongoRead);
const rabbitOk = await waitFor('rabbitmq', rabbitRead);

console.log('4/4 results');
console.log(`  mongodb document survived restart: ${mongoOk ? 'PASS' : 'FAIL'}`);
console.log(`  rabbitmq persistent message survived restart: ${rabbitOk ? 'PASS' : 'FAIL'}`);
process.exit(mongoOk && rabbitOk ? 0 : 1);
