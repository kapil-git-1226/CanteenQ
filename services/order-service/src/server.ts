import { EXCHANGES, QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  mongoReadinessCheck,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, OutboxRelay, declareTopology, metrics } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { loadOrderContext } from './config/context.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';
import { outboxCollection } from './db/collections.js';
import { ensureIndexes } from './db/indexes.js';
import {
  SAGA_REPLY_KEYS,
  startSagaRepliesConsumer,
} from './events/consumers/saga-replies.consumer.js';
import { createOrderServices } from './services/container.js';
import { SagaRecoveryWorker } from './workers/saga-recovery.worker.js';
import { NoShowWorker } from './workers/no-show.worker.js';
import { SagaWatchdog } from './workers/saga-watchdog.worker.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();
const ctx = await loadOrderContext(env);
const services = createOrderServices(ctx);

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startSagaRepliesConsumer>> | undefined;
// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: QUEUES.orderEvents,
        bindings: SAGA_REPLY_KEYS.map((routingKey) => ({
          exchange: EXCHANGES.events,
          routingKey,
        })),
      },
    ]);
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  consumer = await startSagaRepliesConsumer(conn, { saga: services.saga, logger });
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  // Optional: with the broker down the order service is `degraded`, not `down`. It can still accept
  // checkouts as pending (the commands wait in the outbox), within the backlog limits.
  { name: 'rabbitmq', check: () => broker.check(), optional: true },
];

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const app = buildApp({
  logger,
  checks,
  lifecycle,
  ctx,
  services,
  metrics: () => metrics.snapshot(),
});
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'order-service listening'),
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

  const relay = new OutboxRelay({
    collection: outboxCollection(),
    connection: broker,
    logger,
    intervalMs: env.OUTBOX_RELAY_INTERVAL_MS,
  });
  relay.start();
  lifecycle.onShutdown('outbox-relay', () => relay.stop());

  const recovery = new SagaRecoveryWorker(
    services.sagas,
    services.saga,
    logger,
    env.SAGA_POLL_INTERVAL_MS,
    env.SAGA_BATCH_SIZE,
  );
  recovery.start();
  lifecycle.onShutdown('saga-recovery-worker', () => recovery.stop());

  const watchdog = new SagaWatchdog(
    services.sagas,
    outboxCollection(),
    logger,
    env.SAGA_WATCHDOG_INTERVAL_MS,
    env.SAGA_STALE_MS,
  );
  watchdog.start();
  lifecycle.onShutdown('saga-watchdog', () => watchdog.stop());

  const noShow = new NoShowWorker(
    services.orders,
    services.events,
    logger,
    env.NO_SHOW_INTERVAL_MS,
    env.NO_SHOW_GRACE_MS,
  );
  noShow.start();
  lifecycle.onShutdown('no-show-worker', () => noShow.stop());
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
