import { EXCHANGES, QUEUES, SERVICE_QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  mongoReadinessCheck,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, declareTopology } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { buildAuthConfig, loadAuthKeys } from './config/context.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { SERVICE_NAME, buildLogger } from './config/logger.js';
import { ensureIndexes } from './db/indexes.js';
import {
  AUTH_ORDER_EVENT_KEYS,
  startOrderEventsConsumer,
} from './events/consumers/order-events.consumer.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startOrderEventsConsumer>> | undefined;
// Re-runs after every reconnect: topology declaration is idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(
      ch,
      (SERVICE_QUEUES['auth'] ?? []).map((name) => ({
        name,
        bindings:
          name === QUEUES.authEvents
            ? AUTH_ORDER_EVENT_KEYS.map((routingKey) => ({
                exchange: EXCHANGES.events,
                routingKey,
              }))
            : [],
      })),
    );
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  consumer = await startOrderEventsConsumer(conn, { logger });
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  { name: 'rabbitmq', check: () => broker.check() },
];

const keys = await loadAuthKeys(env);
const app = buildApp({
  logger,
  checks,
  lifecycle,
  ctx: { config: buildAuthConfig(env, SERVICE_NAME), keys },
});

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'auth-service listening'),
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
