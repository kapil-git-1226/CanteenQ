#!/usr/bin/env node
/**
 * `npm run seed:demo`: creates the demo accounts (admin, staff, two students) in the auth database
 * running in Compose. Idempotent. Uses the auth service's own DB credentials from the git-ignored
 * .env, reaching MongoDB over the loopback port with directConnection (planning.md section 3).
 * Never run against production: the seed itself also refuses when NODE_ENV=production.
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

const db = 'canteenq_auth';
const uri = `mongodb://${encodeURIComponent(env.MONGO_AUTH_USER)}:${encodeURIComponent(env.MONGO_AUTH_PASSWORD)}@127.0.0.1:27017/${db}?authSource=${db}&directConnection=true`;

const result = spawnSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', 'seed:demo', '-w', '@canteenq/auth-service'],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      MONGODB_URI: uri,
      DEMO_PASSWORD: env.DEMO_PASSWORD,
      BCRYPT_COST: env.BCRYPT_COST ?? '12',
    },
  },
);
process.exit(result.status ?? 1);
