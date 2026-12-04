import { ANALYTICS_EVENT_KEYS, EXCHANGES, QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  loadPublicKeyFile,
  mongoReadinessCheck,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, declareTopology, metrics } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';
import { ensureIndexes } from './db/indexes.js';
import { startProjectionConsumer } from './events/consumers/projection.consumer.js';
import { createAnalyticsServices } from './services/container.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();
const services = createAnalyticsServices(env.DEFAULT_RANGE_DAYS);

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startProjectionConsumer>> | undefined;
// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: QUEUES.analyticsEvents,
        bindings: ANALYTICS_EVENT_KEYS.map((routingKey) => ({
          exchange: EXCHANGES.events,
          routingKey,
        })),
      },
    ]);
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  consumer = await startProjectionConsumer(conn, { projector: services.projector, logger });
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  { name: 'rabbitmq', check: () => broker.check() },
];

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const accessPublicKey = await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH);
const app = buildApp({
  logger,
  checks,
  lifecycle,
  metrics: () => metrics.snapshot(),
  routes: {
    analytics: services.analytics,
    accessPublicKey,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  },
});
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'analytics-service listening'),
);
installSignalHandlers(lifecycle, logger, server);

async function connectDependencies(): Promise<void> {
  await initDb(env.MONGODB_URI, logger);
  lifecycle.onShutdown('mongodb', disconnectMongo);
  await ensureIndexes();
  await broker.start();
  lifecycle.onShutdown('rabbitmq', async () => {
    await consumer?.stop();
    await broker.close();
  });
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
