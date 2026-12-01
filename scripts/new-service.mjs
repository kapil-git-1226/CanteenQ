#!/usr/bin/env node
/**
 * Generic service template. Generates (or refreshes) the skeleton of every service so all eight
 * stay structurally identical (planning.md section 3). Phase 0 skeletons contain only
 * infrastructure wiring: health, config, graceful shutdown, topology. No domain endpoints.
 *
 *   node scripts/new-service.mjs            regenerate all
 *   node scripts/new-service.mjs auth       regenerate one
 *
 * Existing hand-written domain files are never overwritten: only the files listed in
 * `generated()` are written, and only when missing unless `--force` is given.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const NODE_IMAGE = 'node:22.11.0-alpine3.20';

const SERVICES = [
  { key: 'gateway', dir: 'api-gateway', port: 4000, mongo: false, broker: false, extra: [] },
  { key: 'auth', dir: 'auth-service', port: 4001, mongo: true, broker: true, extra: [] },
  { key: 'catalog', dir: 'catalog-service', port: 4002, mongo: true, broker: true, extra: [] },
  { key: 'slot', dir: 'slot-service', port: 4003, mongo: true, broker: true, extra: [] },
  { key: 'order', dir: 'order-service', port: 4004, mongo: true, broker: true, extra: ['sagas'] },
  {
    key: 'payment',
    dir: 'payment-service',
    port: 4005,
    mongo: true,
    broker: true,
    extra: ['providers'],
  },
  {
    key: 'notification',
    dir: 'notification-service',
    port: 4006,
    mongo: false,
    broker: true,
    extra: ['sockets'],
  },
  {
    key: 'analytics',
    dir: 'analytics-service',
    port: 4007,
    mongo: true,
    broker: true,
    extra: ['projections'],
  },
];

const BASE_DIRS = [
  'routes',
  'controllers',
  'domain',
  'services',
  'repositories',
  'models',
  'middleware',
  'validators',
  'events/publishers',
  'events/consumers',
  'workers',
  'tests/unit',
  'tests/integration',
];
const GATEWAY_DIRS = ['routes', 'middleware', 'tests/unit', 'tests/integration'];

const pkgName = (s) => `@canteenq/${s.dir}`;

function packageJson(s) {
  const deps = {
    '@canteenq/contracts': '0.1.0',
    '@canteenq/http-common': '0.1.0',
    '@canteenq/logger': '0.1.0',
    express: '5.3.0',
    zod: '4.6.7',
  };
  if (s.broker) deps['@canteenq/messaging'] = '0.1.0';
  if (s.mongo) deps['mongoose'] = '9.13.1';
  const dev = { '@types/express': '5.0.6', '@types/supertest': '7.2.1', supertest: '7.3.2' };
  return (
    JSON.stringify(
      {
        name: pkgName(s),
        version: '0.1.0',
        private: true,
        type: 'module',
        main: './dist/server.js',
        scripts: {
          dev: 'tsx watch src/server.ts',
          build: 'tsc -p tsconfig.build.json',
          start: 'node dist/server.js',
          typecheck: 'tsc -p tsconfig.json --noEmit',
          test: 'vitest run tests/unit',
        },
        dependencies: Object.fromEntries(Object.entries(deps).sort()),
        devDependencies: dev,
      },
      null,
      2,
    ) + '\n'
  );
}

const tsconfig = `{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "noEmit": true, "types": ["node"] },
  "include": ["src", "tests"]
}
`;
const tsconfigBuild = `{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src", "types": ["node"] },
  "include": ["src"]
}
`;

function envExample(s) {
  const L = ['# Host-run example (npm run dev). In Compose these come from the root .env.'];
  L.push('NODE_ENV=development', 'LOG_LEVEL=info', `PORT=${s.port}`);
  if (s.key === 'gateway') {
    L.push(
      'CLIENT_ORIGIN=http://localhost:5173',
      '# Leave empty for services not enabled in this deployment',
      'AUTH_URL=http://localhost:4001',
      'CATALOG_URL=http://localhost:4002',
      'SLOT_URL=http://localhost:4003',
      'ORDER_URL=http://localhost:4004',
      'PAYMENT_URL=',
      'NOTIFICATION_URL=',
      'ANALYTICS_URL=',
    );
  }
  if (s.mongo) {
    const db = {
      auth: 'canteenq_auth',
      catalog: 'canteenq_catalog',
      slot: 'canteenq_slots',
      order: 'canteenq_orders',
      payment: 'canteenq_payments',
      analytics: 'canteenq_analytics',
    }[s.key];
    L.push(
      `# Host: mongodb://${s.key}_svc:PASSWORD@127.0.0.1:27017/${db}?authSource=${db}&directConnection=true`,
      `# Compose: mongodb://${s.key}_svc:PASSWORD@mongodb:27017/${db}?replicaSet=rs0&authSource=${db}`,
      `MONGODB_URI=mongodb://${s.key}_svc:SERVICE_PASSWORD@127.0.0.1:27017/${db}?authSource=${db}&directConnection=true`,
    );
  }
  if (s.broker) L.push(`RABBITMQ_URL=amqp://${s.key}_svc:SERVICE_PASSWORD@127.0.0.1:5672/canteenq`);
  return L.join('\n') + '\n';
}

function envTs(s) {
  const fields = [];
  if (s.key === 'gateway') {
    fields.push(
      "  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),",
      '  AUTH_URL: optionalUrl,',
      '  CATALOG_URL: optionalUrl,',
      '  SLOT_URL: optionalUrl,',
      '  ORDER_URL: optionalUrl,',
      '  PAYMENT_URL: optionalUrl,',
      '  NOTIFICATION_URL: optionalUrl,',
      '  ANALYTICS_URL: optionalUrl,',
    );
  }
  if (s.mongo) fields.push("  MONGODB_URI: z.string().startsWith('mongodb'),");
  if (s.broker) fields.push("  RABBITMQ_URL: z.string().startsWith('amqp'),");
  const imp =
    s.key === 'gateway' ? 'baseEnvSchema, optionalUrl, parseEnv' : 'baseEnvSchema, parseEnv';
  return `import { ${imp} } from '@canteenq/http-common';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
${fields.join('\n')}
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  return parseEnv(envSchema, { PORT: '${s.port}', ...source });
}
`;
}

const loggerTs = (s) => `import { createLogger } from '@canteenq/logger';
import type { Env } from './env.js';

export const SERVICE_NAME = '${s.dir}';

export function buildLogger(env: Pick<Env, 'LOG_LEVEL'>) {
  return createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL });
}
`;

const dbTs = `import { connectMongo, disconnectMongo } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';

/** Connect with startup retries and verify the node supports transactions. */
export async function initDb(uri: string, logger: Logger): Promise<void> {
  await connectMongo(uri, logger);
}

export { disconnectMongo };
`;

function appTs(s) {
  if (s.key === 'gateway') {
    return `import {
  createBaseApp,
  finalizeApp,
  probeDownstream,
  type DownstreamTarget,
  type Lifecycle,
} from '@canteenq/http-common';
import type { CheckResult } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';

export interface GatewayDeps {
  logger: Logger;
  lifecycle?: Lifecycle;
  corsOrigins: string[];
  downstreams: DownstreamTarget[];
  fetchImpl?: typeof fetch;
}

/**
 * Phase 0 gateway: health aggregation only. Auth, proxying and rate limiting arrive in Phase 1.
 * The gateway owns no domain database.
 */
export function buildApp(deps: GatewayDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    lifecycle: deps.lifecycle,
    corsOrigins: deps.corsOrigins,
  });

  app.get('/api/v1/health', async (_req, res) => {
    const requestId = res.getHeader('x-request-id') as string;
    const entries = await Promise.all(
      deps.downstreams.map(
        async (d) => [d.name, await probeDownstream(d, requestId, 2_000, deps.fetchImpl)] as const,
      ),
    );
    const checks: Record<string, CheckResult> = Object.fromEntries(entries);
    const down = Object.values(checks).some((c) => c.status === 'down');
    if (down) {
      res.status(503).json({
        success: false,
        error: { code: 'UNAVAILABLE', message: 'One or more services are unavailable', details: { checks } },
        requestId,
      });
      return;
    }
    res.json({ success: true, data: { status: 'ok', service: SERVICE_NAME, checks } });
  });

  return finalizeApp(app);
}
`;
  }
  return `import {
  createBaseApp,
  finalizeApp,
  type Lifecycle,
  type ReadinessCheck,
} from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { Express } from 'express';
import { SERVICE_NAME } from './config/logger.js';

export interface AppDeps {
  logger: Logger;
  checks: ReadinessCheck[];
  lifecycle?: Lifecycle;
}

/**
 * Phase 0 skeleton: health endpoints, request IDs and error envelopes only. Domain routes are
 * registered here in later phases. Internal service: never called directly by browsers.
 */
export function buildApp(deps: AppDeps): Express {
  const app = createBaseApp({
    service: SERVICE_NAME,
    logger: deps.logger,
    checks: deps.checks,
    lifecycle: deps.lifecycle,
  });
  return finalizeApp(app);
}
`;
}

function serverTs(s) {
  if (s.key === 'gateway') {
    return `import { Lifecycle, installSignalHandlers } from '@canteenq/http-common';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const app = buildApp({
  logger,
  lifecycle,
  corsOrigins: [env.CLIENT_ORIGIN],
  downstreams: [
    { name: 'auth', url: env.AUTH_URL },
    { name: 'catalog', url: env.CATALOG_URL },
    { name: 'slot', url: env.SLOT_URL },
    { name: 'order', url: env.ORDER_URL },
    { name: 'payment', url: env.PAYMENT_URL },
    { name: 'notification', url: env.NOTIFICATION_URL },
    { name: 'analytics', url: env.ANALYTICS_URL },
  ],
});

const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'api-gateway listening'));
installSignalHandlers(lifecycle, logger, server);
`;
  }
  const imports = ['Lifecycle', 'installSignalHandlers', 'type ReadinessCheck'];
  if (s.mongo) imports.push('mongoReadinessCheck');
  const pre = [];
  if (s.broker) {
    pre.push(
      "import { SERVICE_QUEUES } from '@canteenq/contracts';",
      "import { BrokerConnection, declareTopology } from '@canteenq/messaging';",
    );
  }
  const mongoImp = s.mongo ? "import { disconnectMongo, initDb } from './config/db.js';\n" : '';
  const checks = [];
  if (s.mongo) checks.push('  mongoReadinessCheck,');
  if (s.broker) checks.push("  { name: 'rabbitmq', check: () => broker.check() },");
  const brokerSetup = s.broker
    ? `
const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
// Re-runs after every reconnect: topology declaration is idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, (SERVICE_QUEUES['${s.key}'] ?? []).map((name) => ({ name })));
  } finally {
    await ch.close();
  }
});
`
    : '';
  const connect = [];
  if (s.mongo)
    connect.push(
      "  await initDb(env.MONGODB_URI, logger);\n  lifecycle.onShutdown('mongodb', disconnectMongo);",
    );
  if (s.broker)
    connect.push(
      "  await broker.start();\n  lifecycle.onShutdown('rabbitmq', () => broker.close());",
    );
  return `${pre.join('\n')}${pre.length ? '\n' : ''}import { ${imports.join(', ')} } from '@canteenq/http-common';
import { buildApp } from './app.js';
${mongoImp}import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();
${brokerSetup}
const checks: ReadinessCheck[] = [
${checks.join('\n')}
];

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const app = buildApp({ logger, checks, lifecycle });
const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, '${s.dir} listening'));
installSignalHandlers(lifecycle, logger, server);

async function connectDependencies(): Promise<void> {
${connect.join('\n')}
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
`;
}

function testTs(s) {
  if (s.key === 'gateway') {
    return `import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';

const logger = createLogger({ service: 'test', level: 'silent' });
const ok = () => vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));

describe('api-gateway', () => {
  it('serves /health/live and /health/ready', async () => {
    const app = buildApp({ logger, corsOrigins: [], downstreams: [] });
    expect((await request(app).get('/health/live')).body.status).toBe('ok');
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  it('/api/v1/health aggregates enabled downstreams and skips disabled ones', async () => {
    const fetchImpl = ok() as unknown as typeof fetch;
    const app = buildApp({
      logger,
      corsOrigins: [],
      downstreams: [
        { name: 'auth', url: 'http://auth:4001' },
        { name: 'payment', url: undefined },
      ],
      fetchImpl,
    });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.checks.auth.status).toBe('up');
    expect(res.body.data.checks.payment.status).toBe('not_enabled');
  });

  it('/api/v1/health is 503 with the error envelope when a downstream is down', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const app = buildApp({
      logger,
      corsOrigins: [],
      downstreams: [{ name: 'auth', url: 'http://auth:4001' }],
      fetchImpl,
    });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('UNAVAILABLE');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('returns the 404 envelope for unknown routes', async () => {
    const app = buildApp({ logger, corsOrigins: [], downstreams: [] });
    const res = await request(app).get('/api/v1/orders');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('allows only the configured CORS origin', async () => {
    const app = buildApp({ logger, corsOrigins: ['http://localhost:5173'], downstreams: [] });
    const good = await request(app).get('/health/live').set('Origin', 'http://localhost:5173');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const bad = await request(app).get('/health/live').set('Origin', 'http://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
`;
  }
  return `import { createLogger } from '@canteenq/logger';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

const logger = createLogger({ service: 'test', level: 'silent' });

describe('${s.dir}', () => {
  it('/health/live is ok', async () => {
    const res = await request(buildApp({ logger, checks: [] })).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: '${s.dir}' });
  });

  it('/health/ready is 503 when a dependency is down', async () => {
    const app = buildApp({
      logger,
      checks: [{ name: 'dep', check: async () => Promise.reject(new Error('down')) }],
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.dep.status).toBe('down');
  });

  it('exposes no domain endpoints yet (404 envelope)', async () => {
    const res = await request(buildApp({ logger, checks: [] })).get('/api/v1/anything');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.requestId).toBeTruthy();
  });
});
`;
}

function envTestTs(s) {
  const need = [];
  if (s.mongo) need.push("MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0'");
  if (s.broker) need.push("RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq'");
  const good = need.length ? need.join(', ') + ', ' : '';
  return `import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

describe('${s.dir} env', () => {
  it('defaults PORT to ${s.port}', () => {
    expect(loadEnv({ ${good}NODE_ENV: 'test' }).PORT).toBe(${s.port});
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ${good}LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
${
  s.mongo
    ? `
  it('requires MONGODB_URI', () => {
    expect(() => loadEnv({ ${s.broker ? "RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq'" : ''} })).toThrow(/MONGODB_URI/);
  });
`
    : s.broker
      ? `
  it('requires RABBITMQ_URL', () => {
    expect(() => loadEnv({})).toThrow(/RABBITMQ_URL/);
  });
`
      : ''
}}); 
`;
}

function dockerfile(s) {
  const name = pkgName(s);
  const buildPkgs = ['contracts', 'logger', 'http-common'];
  if (s.broker) buildPkgs.push('messaging');
  const ws = buildPkgs.map((p) => `-w @canteenq/${p}`).join(' ');
  return `# syntax=docker/dockerfile:1
# Build context: repository root (compose sets \`context: .\`).
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY services ./services
RUN npm ci --no-audit --no-fund -w ${name} --include-workspace-root
RUN npm run build ${ws} -w ${name}

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps ./apps
COPY packages ./packages
COPY services ./services
RUN npm ci --omit=dev --no-audit --no-fund -w ${name}

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
${buildPkgs.map((p) => `COPY --from=build --chown=node:node /app/packages/${p}/package.json ./packages/${p}/package.json\nCOPY --from=build --chown=node:node /app/packages/${p}/dist ./packages/${p}/dist`).join('\n')}
COPY --from=build --chown=node:node /app/services/${s.dir}/package.json ./services/${s.dir}/package.json
COPY --from=build --chown=node:node /app/services/${s.dir}/dist ./services/${s.dir}/dist
COPY --chown=node:node package.json ./package.json
USER node
WORKDIR /app/services/${s.dir}
EXPOSE ${s.port}
CMD ["node", "dist/server.js"]
`;
}

function generated(s) {
  const base = `services/${s.dir}`;
  const files = {
    [`${base}/package.json`]: packageJson(s),
    [`${base}/tsconfig.json`]: tsconfig,
    [`${base}/tsconfig.build.json`]: tsconfigBuild,
    [`${base}/.env.example`]: envExample(s),
    [`${base}/Dockerfile`]: dockerfile(s),
    [`${base}/src/app.ts`]: appTs(s),
    [`${base}/src/server.ts`]: serverTs(s),
    [`${base}/src/config/env.ts`]: envTs(s),
    [`${base}/src/config/logger.ts`]: loggerTs(s),
    [`${base}/tests/unit/app.test.ts`]: testTs(s),
    [`${base}/tests/unit/env.test.ts`]: envTestTs(s),
  };
  if (s.mongo) files[`${base}/src/config/db.ts`] = dbTs;
  const dirs = s.key === 'gateway' ? GATEWAY_DIRS : [...BASE_DIRS, ...s.extra];
  for (const d of dirs) {
    if (d.startsWith('tests/integration') || !d.startsWith('tests'))
      files[`${base}/${d.startsWith('tests') ? d : 'src/' + d}/.gitkeep`] = '';
  }
  return files;
}

let written = 0;
let kept = 0;
for (const s of SERVICES) {
  if (only.length && !only.includes(s.key)) continue;
  for (const [rel, content] of Object.entries(generated(s))) {
    const abs = join(root, rel);
    if (existsSync(abs) && !force) {
      kept++;
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    written++;
  }
}
console.log(`new-service: ${written} file(s) written, ${kept} existing file(s) kept`);
