#!/usr/bin/env node
/**
 * `npm run seed:demo`: creates demo data in the databases running in Compose (auth accounts,
 * catalog outlet/menu). Idempotent. Uses each service's own DB credentials from the git-ignored
 * .env, reaching MongoDB over the loopback port with directConnection (planning.md section 3).
 * Never run against production: each seed script also refuses when NODE_ENV=production.
 */
import { spawnSync } from 'node:child_process';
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

const mongoPort = Number(process.env.DEMO_MONGO_PORT ?? 27017);
if (!Number.isInteger(mongoPort) || mongoPort < 1 || mongoPort > 65_535) {
  throw new Error('DEMO_MONGO_PORT must be a valid port number.');
}

function mongoUri(user, password, db) {
  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@127.0.0.1:${mongoPort}/${db}?authSource=${db}&directConnection=true`;
}

const seeds = [
  {
    pkg: '@canteenq/auth-service',
    env: {
      MONGODB_URI: mongoUri(env.MONGO_AUTH_USER, env.MONGO_AUTH_PASSWORD, 'canteenq_auth'),
      DEMO_PASSWORD: env.DEMO_PASSWORD,
      BCRYPT_COST: env.BCRYPT_COST ?? '12',
    },
  },
  {
    pkg: '@canteenq/catalog-service',
    env: {
      MONGODB_URI: mongoUri(env.MONGO_CATALOG_USER, env.MONGO_CATALOG_PASSWORD, 'canteenq_catalog'),
    },
  },
  {
    pkg: '@canteenq/slot-service',
    env: {
      MONGODB_URI: mongoUri(env.MONGO_SLOT_USER, env.MONGO_SLOT_PASSWORD, 'canteenq_slots'),
    },
  },
];

for (const seed of seeds) {
  const result = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['run', 'seed:demo', '-w', seed.pkg],
    {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, NODE_ENV: 'development', ...seed.env },
    },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}
