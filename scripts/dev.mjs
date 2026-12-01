#!/usr/bin/env node
/**
 * Host development: runs selected services and the frontend with hot reload, pointing at the
 * Compose infrastructure through loopback ports.
 *
 *   docker compose up -d mongodb mongo-init rabbitmq     # infrastructure only
 *   npm run dev                                         # gateway, auth, catalog, slot, order, frontend
 *   npm run dev -- auth gateway                         # a subset
 *
 * Host connections use `directConnection=true` because the replica set advertises the in-network
 * hostname `mongodb:27017` (planning.md section 3).
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const SERVICES = {
  gateway: { pkg: '@canteenq/api-gateway', port: 4000 },
  auth: { pkg: '@canteenq/auth-service', port: 4001, db: 'canteenq_auth' },
  catalog: { pkg: '@canteenq/catalog-service', port: 4002, db: 'canteenq_catalog' },
  slot: { pkg: '@canteenq/slot-service', port: 4003, db: 'canteenq_slots' },
  order: { pkg: '@canteenq/order-service', port: 4004, db: 'canteenq_orders' },
  payment: { pkg: '@canteenq/payment-service', port: 4005, db: 'canteenq_payments' },
  notification: { pkg: '@canteenq/notification-service', port: 4006 },
  analytics: { pkg: '@canteenq/analytics-service', port: 4007, db: 'canteenq_analytics' },
};
const CORE = ['gateway', 'auth', 'catalog', 'slot', 'order'];
const wanted = process.argv.slice(2).filter((a) => a !== 'frontend');
const selected = wanted.length ? wanted : CORE;
const withFrontend = wanted.length === 0 || process.argv.includes('frontend');

const children = [];
function run(name, args, extraEnv) {
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: root,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const tag = `[${name}] `;
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (d) => process.stdout.write(String(d).replace(/^/gm, tag)));
  }
  child.on('exit', (code) => console.log(`${tag}exited with ${code}`));
  children.push(child);
}

for (const key of selected) {
  const s = SERVICES[key];
  if (!s) {
    console.error(`unknown service "${key}". Choose from: ${Object.keys(SERVICES).join(', ')}`);
    process.exit(1);
  }
  const svcEnv = {
    PORT: String(s.port),
    NODE_ENV: 'development',
    LOG_LEVEL: env.LOG_LEVEL ?? 'info',
  };
  if (s.db) {
    const U = key.toUpperCase();
    svcEnv.MONGODB_URI = `mongodb://${env[`MONGO_${U}_USER`]}:${env[`MONGO_${U}_PASSWORD`]}@127.0.0.1:27017/${s.db}?authSource=${s.db}&directConnection=true`;
  }
  if (key !== 'gateway') {
    const U = key.toUpperCase();
    svcEnv.RABBITMQ_URL = `amqp://${env[`RABBITMQ_${U}_USER`]}:${env[`RABBITMQ_${U}_PASSWORD`]}@127.0.0.1:5672/${env.RABBITMQ_VHOST}`;
  } else {
    Object.assign(svcEnv, {
      CLIENT_ORIGIN: env.CLIENT_ORIGIN ?? 'http://localhost:5173',
      AUTH_URL: selected.includes('auth') ? 'http://127.0.0.1:4001' : '',
      CATALOG_URL: selected.includes('catalog') ? 'http://127.0.0.1:4002' : '',
      SLOT_URL: selected.includes('slot') ? 'http://127.0.0.1:4003' : '',
      ORDER_URL: selected.includes('order') ? 'http://127.0.0.1:4004' : '',
      PAYMENT_URL: selected.includes('payment') ? 'http://127.0.0.1:4005' : '',
      NOTIFICATION_URL: selected.includes('notification') ? 'http://127.0.0.1:4006' : '',
      ANALYTICS_URL: selected.includes('analytics') ? 'http://127.0.0.1:4007' : '',
    });
  }
  run(key, ['run', 'dev', '-w', s.pkg], svcEnv);
}
if (withFrontend) run('frontend', ['run', 'dev', '-w', '@canteenq/frontend'], {});

const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
