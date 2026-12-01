import { SERVICE_QUEUES } from '@canteenq/contracts';
import { BrokerConnection, declareTopology } from '@canteenq/messaging';
import {
  Lifecycle,
  installSignalHandlers,
  type ReadinessCheck,
  mongoReadinessCheck,
} from '@canteenq/http-common';
import { buildApp } from './app.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
// Re-runs after every reconnect: topology declaration is idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(
      ch,
      (SERVICE_QUEUES['analytics'] ?? []).map((name) => ({ name })),
    );
  } finally {
    await ch.close();
  }
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  { name: 'rabbitmq', check: () => broker.check() },
];

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const app = buildApp({ logger, checks, lifecycle });
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'analytics-service listening'),
);
installSignalHandlers(lifecycle, logger, server);

async function connectDependencies(): Promise<void> {
  await initDb(env.MONGODB_URI, logger);
  lifecycle.onShutdown('mongodb', disconnectMongo);
  await broker.start();
  lifecycle.onShutdown('rabbitmq', () => broker.close());
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
