import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const prefix = 'ghcr.io/example/canteenq';
const services = [
  'api-gateway',
  'auth-service',
  'catalog-service',
  'slot-service',
  'order-service',
  'payment-service',
  'notification-service',
  'analytics-service',
  'frontend',
];
const release = (analytics) =>
  services
    .map((service) => {
      const key = service.toUpperCase().replaceAll('-', '_') + '_IMAGE';
      const suffix = service === 'analytics-service' ? analytics : 'a';
      return `${key}=${prefix}/${service}@sha256:${suffix.repeat(64)}\n`;
    })
    .join('');

function deploy(t, fail) {
  const dir = mkdtempSync(join(tmpdir(), 'canteenq-deploy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = join(dir, 'state');
  mkdirSync(state);
  const current = join(state, 'current.env');
  const next = join(dir, 'candidate.env');
  const host = join(dir, 'host.env');
  const log = join(dir, 'docker.log');
  const stub = join(dir, 'stub.mjs');
  writeFileSync(current, release('a'));
  writeFileSync(next, release('b'));
  writeFileSync(
    host,
    `SITE_ORIGIN=https://demo.example\nSITE_ADDRESS=demo.example\nDEPLOY_SECRET_DIR=${dir.replaceAll('\\', '/')}\n`,
  );
  writeFileSync(
    stub,
    `
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    import { appendFileSync } from 'node:fs';
    const child = createRequire(import.meta.url)('node:child_process');
    child.execFileSync = (command, args, options) => {
      const replacement = options.env.ANALYTICS_SERVICE_IMAGE.endsWith('b'.repeat(64));
      appendFileSync(process.env.TEST_LOG, JSON.stringify({command, args, replacement}) + '\\n');
      if (args.includes('up') && replacement && process.env.TEST_FAIL === '1') throw new Error('candidate failed');
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url) => url.pathname === '/'
      ? new Response('<div id="root"></div>')
      : Response.json({success:true, data:{checks:Object.fromEntries(
          Array.from({length:7}, (_, i) => [i, {status:'up'}])
        )}});
  `,
  );
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(stub).href,
      'scripts/deploy.mjs',
      'deploy',
      next,
      'analytics-service',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        DEPLOY_HOST_ENV: host,
        DEPLOY_ORIGIN: 'https://demo.example',
        DEPLOY_STATE_DIR: state,
        DEPLOY_IMAGE_PREFIX: prefix,
        TEST_LOG: log,
        TEST_FAIL: fail ? '1' : '0',
      },
    },
  );
  const calls = readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  return { result, calls, current: readFileSync(current, 'utf8') };
}

test('updates only the chosen service and commits its verified image', (t) => {
  const { result, calls, current } = deploy(t, false);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(current, release('b'));
  assert.deepEqual(
    calls.map((call) => call.args.at(-1)),
    ['analytics-service', 'analytics-service'],
  );
  assert.ok(calls[1].args.includes('--no-deps'));
});

test('reapplies the previous image after a failed replacement', (t) => {
  const { result, calls, current } = deploy(t, true);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(current, release('a'));
  assert.deepEqual(
    calls.map((call) => call.replacement),
    [true, true, false],
  );
  assert.ok(calls[2].args.includes('--no-deps'));
});
