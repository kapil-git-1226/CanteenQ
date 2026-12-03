import { COMMAND_ROUTING_KEYS, EXCHANGES, QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  mongoReadinessCheck,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, OutboxRelay, declareTopology, metrics } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { loadSlotContext } from './config/context.js';
import { disconnectMongo, initDb } from './config/db.js';
import { loadEnv } from './config/env.js';
import { buildLogger } from './config/logger.js';
import { outboxCollection } from './db/collections.js';
import { ensureIndexes } from './db/indexes.js';
import { startOutletEventsConsumer } from './events/consumers/outlet-events.consumer.js';
import { startSlotCommandsConsumer } from './events/consumers/slot-commands.consumer.js';
import { createSlotServices } from './services/container.js';
import { SlotReservationExpiryWorker } from './workers/reservation-expiry.worker.js';
import { SlotGenerationWorker } from './workers/slot-generation.worker.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();
const ctx = await loadSlotContext(env);
const services = createSlotServices(ctx, logger);

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
type Running = Awaited<ReturnType<typeof startSlotCommandsConsumer>>;
let commands: Running | undefined;
let outletEvents: Running | undefined;
// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: QUEUES.slotCommands,
        bindings: [
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.slotReserve },
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.slotConfirm },
          { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.slotRelease },
        ],
      },
      {
        name: QUEUES.slotEvents,
        bindings: [{ exchange: EXCHANGES.events, routingKey: 'outlet.updated' }],
      },
    ]);
  } finally {
    await ch.close();
  }
  await commands?.stop();
  await outletEvents?.stop();
  commands = await startSlotCommandsConsumer(conn, {
    reservations: services.reservations,
    logger,
  });
  outletEvents = await startOutletEventsConsumer(conn, {
    projection: services.projection,
    logger,
  });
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
  ctx,
  services,
  metrics: () => metrics.snapshot(),
});
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'slot-service listening'),
);
installSignalHandlers(lifecycle, logger, server);

async function connectDependencies(): Promise<void> {
  await initDb(env.MONGODB_URI, logger);
  lifecycle.onShutdown('mongodb', disconnectMongo);
  await ensureIndexes();
  await broker.start();
  lifecycle.onShutdown('rabbitmq', async () => {
    await commands?.stop();
    await outletEvents?.stop();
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

  const expiry = new SlotReservationExpiryWorker(
    services.reservations,
    logger,
    env.RESERVATION_EXPIRY_INTERVAL_MS,
    env.RESERVATION_EXPIRY_BATCH_SIZE,
  );
  expiry.start();
  lifecycle.onShutdown('slot-reservation-expiry-worker', () => expiry.stop());

  // Repair any outlet change missed while this service was down, then keep slots generated.
  // The catalog may still be starting, so a failure here is logged and retried by the events.
  void services.projection
    .reconcileKnown()
    .then((r) => logger.info(r, 'outlet projection reconciled'))
    .catch((err: unknown) => logger.warn({ err }, 'outlet projection reconcile failed'));

  const generation = new SlotGenerationWorker(
    services.schedule,
    logger,
    env.SLOT_GENERATION_INTERVAL_MS,
    env.SLOT_GENERATION_DAYS,
  );
  generation.start();
  lifecycle.onShutdown('slot-generation-worker', () => generation.stop());
}

connectDependencies().catch((err: unknown) => {
  logger.fatal({ err }, 'dependency startup failed');
  process.exit(1);
});
