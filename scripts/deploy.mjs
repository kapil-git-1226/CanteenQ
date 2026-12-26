import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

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
const key = (service) => service.toUpperCase().replaceAll('-', '_') + '_IMAGE';
const [action, source, target = 'all'] = process.argv.slice(2);
if (
  !['deploy', 'rollback'].includes(action) ||
  !source ||
  (target !== 'all' && !services.includes(target))
) {
  throw new Error('Usage: node scripts/deploy.mjs deploy|rollback release.env [all|service]');
}
const hostEnv = process.env.DEPLOY_HOST_ENV;
const state = resolve(process.env.DEPLOY_STATE_DIR ?? '.release');
const prefix = process.env.DEPLOY_IMAGE_PREFIX;
if (!hostEnv || !process.env.DEPLOY_ORIGIN || !/^ghcr\.io\/[a-z0-9._/-]+$/.test(prefix ?? '')) {
  throw new Error('Set DEPLOY_HOST_ENV, DEPLOY_ORIGIN (HTTPS), and DEPLOY_IMAGE_PREFIX (GHCR).');
}
const origin = new URL(process.env.DEPLOY_ORIGIN);
const host = parseEnv(readFileSync(hostEnv, 'utf8'));
if (
  origin.protocol !== 'https:' ||
  origin.href !== origin.origin + '/' ||
  host.SITE_ORIGIN !== origin.origin ||
  host.SITE_ADDRESS !== origin.hostname ||
  !isAbsolute(host.DEPLOY_SECRET_DIR ?? '')
) {
  throw new Error(
    'SITE_ADDRESS, SITE_ORIGIN and DEPLOY_ORIGIN must agree on HTTPS. DEPLOY_SECRET_DIR must be absolute.',
  );
}

function manifest(path) {
  const parsed = Object.fromEntries(
    readFileSync(path, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const separator = line.indexOf('=');
        return [line.slice(0, separator), line.slice(separator + 1)];
      }),
  );
  for (const service of services) {
    const image = parsed[key(service)];
    const route = `${prefix}/${service}@sha256:`;
    if (!image?.startsWith(route) || !/^[a-f0-9]{64}$/.test(image.slice(route.length))) {
      throw new Error(`Missing or invalid image digest for ${service}.`);
    }
  }
  return Object.fromEntries(services.map((service) => [key(service), parsed[key(service)]]));
}

function writeManifest(path, images) {
  writeFileSync(
    path,
    Object.entries(images)
      .map(([name, image]) => `${name}=${image}\n`)
      .join(''),
    { mode: 0o600 },
  );
}

function compose(images, ...args) {
  execFileSync('docker', ['compose', '--env-file', hostEnv, '-f', 'compose.prod.yaml', ...args], {
    stdio: 'inherit',
    env: {
      ...process.env,
      SITE_ADDRESS: host.SITE_ADDRESS,
      SITE_ORIGIN: host.SITE_ORIGIN,
      DEPLOY_SECRET_DIR: host.DEPLOY_SECRET_DIR,
      ...images,
    },
  });
}

async function smoke() {
  for (let i = 0; i < 20; i++) {
    try {
      const [frontend, health] = await Promise.all(
        ['/', '/api/v1/health'].map((path) =>
          fetch(new URL(path, origin), { signal: AbortSignal.timeout(5000) }),
        ),
      );
      const body = await health.json();
      if (
        frontend.ok &&
        (await frontend.text()).includes('id="root"') &&
        health.ok &&
        body.success &&
        Object.keys(body.data.checks).length === 7 &&
        Object.values(body.data.checks).every((check) => check.status === 'up')
      )
        return;
    } catch {
      // Allow the edge and the gateway time to become reachable after a replacement.
    }
    await sleep(3000);
  }
  throw new Error('HTTPS smoke check failed.');
}

mkdirSync(state, { recursive: true, mode: 0o700 });
const lock = join(state, 'lock');
mkdirSync(lock);
try {
  const current = join(state, 'current.env');
  const candidate = manifest(source);
  const previous = existsSync(current) ? manifest(current) : undefined;
  if (!previous && target !== 'all') throw new Error('First deployment requires all services.');
  const selected =
    target === 'all'
      ? services.filter(
          (service) => !previous || previous[key(service)] !== candidate[key(service)],
        )
      : [target].filter((service) => previous[key(service)] !== candidate[key(service)]);
  if (selected.length === 0) {
    await smoke();
  } else {
    const next = {
      ...previous,
      ...Object.fromEntries(selected.map((service) => [key(service), candidate[key(service)]])),
    };
    // Pull before replacing anything, so a registry failure leaves the running stack intact.
    compose(next, 'pull', ...selected);
    if (previous) writeManifest(join(state, `rollback-${Date.now()}.env`), previous);
    const staged = join(state, 'next.env');
    writeManifest(staged, next);
    try {
      compose(
        next,
        'up',
        '-d',
        '--wait',
        '--wait-timeout',
        '180',
        ...(previous ? ['--no-deps', ...selected] : []),
      );
      await smoke();
      renameSync(staged, current);
    } catch (error) {
      if (previous) {
        compose(previous, 'up', '-d', '--wait', '--wait-timeout', '180', '--no-deps', ...selected);
        await smoke();
      }
      throw error;
    }
    console.log(`Verified HTTPS deployment of ${selected.join(', ')}.`);
  }
} finally {
  rmdirSync(lock);
}
