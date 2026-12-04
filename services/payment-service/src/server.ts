import { EXCHANGES, QUEUES } from '@canteenq/contracts';
import { BrokerConnection, OutboxRelay, declareTopology, metrics } from '@canteenq/messaging';
import {
  Lifecycle,
  installSignalHandlers,
  type ReadinessCheck,
  mongoReadinessCheck,
} from '@canteenq/http-common';
import { buildApp } from './app.js';
import { loadPaymentContext } from './config/context.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';
import { outboxCollection } from './db/collections.js';
import { ensureIndexes } from './db/indexes.js';
import {
  PAYMENT_COMMAND_KEYS,
  startPaymentCommandsConsumer,
} from './events/consumers/commands.consumer.js';
import { createPaymentServices } from './services/container.js';
import { ReconcileWorker } from './workers/reconcile.worker.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();
const ctx = await loadPaymentContext(env);
const services = createPaymentServices(ctx, logger);

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startPaymentCommandsConsumer>> | undefined;
// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: QUEUES.paymentCommands,
        bindings: PAYMENT_COMMAND_KEYS.map((routingKey) => ({
          exchange: EXCHANGES.commands,
          routingKey,
        })),
      },
    ]);
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  consumer = await startPaymentCommandsConsumer(conn, { payments: services.payments, logger });
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  { name: 'rabbitmq', check: () => broker.check() },
];

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const app = buildApp({
  logger,
  checks,
  lifecycle,
  metrics: () => metrics.snapshot(),
  routes: {
    payments: services.payments,
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET,
    accessPublicKey: ctx.accessPublicKey,
    callerKeys: ctx.callerKeys,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  },
});
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT, provider: ctx.provider.name }, 'payment-service listening'),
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

  const reconcile = new ReconcileWorker(services.payments, logger, env.RECONCILE_INTERVAL_MS);
  reconcile.start();
  lifecycle.onShutdown('reconcile-worker', () => reconcile.stop());
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
