import { COMMAND_ROUTING_KEYS, EXCHANGES, SERVICE_QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  mongoReadinessCheck,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, OutboxRelay, declareTopology, metrics } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { buildCatalogConfig, loadCatalogKeys } from './config/context.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { SERVICE_NAME, buildLogger } from './config/logger.js';
import { outboxCollection } from './db/collections.js';
import { ensureIndexes } from './db/indexes.js';
import { startInventoryCommandsConsumer } from './events/consumers/inventory-commands.consumer.js';
import { InventoryRepository } from './repositories/inventory.repository.js';
import { MenuItemRepository } from './repositories/menu-item.repository.js';
import { OutletRepository } from './repositories/outlet.repository.js';
import { ReservationRepository } from './repositories/reservation.repository.js';
import { CatalogEventsService } from './services/events.service.js';
import { InventoryService } from './services/inventory.service.js';
import { ReservationExpiryWorker } from './workers/reservation-expiry.worker.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startInventoryCommandsConsumer>> | undefined;
// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: SERVICE_QUEUES['catalog']![0]!,
        bindings: [
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryReserve },
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryConfirm },
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryRelease },
        ],
      },
    ]);
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  consumer = await startInventoryCommandsConsumer(conn, {
    inventoryService: new InventoryService(
      new OutletRepository(),
      new MenuItemRepository(),
      new InventoryRepository(),
      new ReservationRepository(),
    ),
    events: new CatalogEventsService(outboxCollection()),
    logger,
  });
});

const checks: ReadinessCheck[] = [
  mongoReadinessCheck,
  { name: 'rabbitmq', check: () => broker.check() },
];

const keys = await loadCatalogKeys(env);
const app = buildApp({
  logger,
  checks,
  lifecycle,
  ctx: { config: buildCatalogConfig(env, SERVICE_NAME), keys },
  metrics: () => metrics.snapshot(),
});

// Listen first so /health/live answers while dependencies connect; /health/ready stays 503
// until they are usable, and keeps reporting runtime outages afterwards.
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'catalog-service listening'),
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

  const expiry = new ReservationExpiryWorker(
    new ReservationRepository(),
    new InventoryRepository(),
    new CatalogEventsService(outboxCollection()),
    logger,
    env.RESERVATION_EXPIRY_INTERVAL_MS,
    env.RESERVATION_EXPIRY_BATCH_SIZE,
  );
  expiry.start();
  lifecycle.onShutdown('reservation-expiry-worker', () => expiry.stop());
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
