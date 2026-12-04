#!/usr/bin/env node
/**
 * `npm run seed:analytics [-- --days 30 --outlet main-canteen --seed 7]`: projects labelled
 * SYNTHETIC history into the analytics database running in Compose, through the same code as real
 * events. Idempotent. Uses the analytics service's own DB credentials from the git-ignored .env.
 * Also runs `explain` when called as `npm run analytics:explain`.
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
const [mode = 'seed', ...rest] = process.argv.slice(2);
const script = mode === 'explain' ? 'explain' : 'seed:analytics';
const db = 'canteenq_analytics';
const uri = `mongodb://${encodeURIComponent(env.MONGO_ANALYTICS_USER)}:${encodeURIComponent(env.MONGO_ANALYTICS_PASSWORD)}@127.0.0.1:27017/${db}?authSource=${db}&directConnection=true`;

const result = spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', script, '-w', '@canteenq/analytics-service', ...(rest.length ? ['--', ...rest] : [])],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, NODE_ENV: 'development', MONGODB_URI: uri },
  },
);
process.exit(result.status ?? 1);
