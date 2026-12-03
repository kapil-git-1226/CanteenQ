import { EXCHANGES, QUEUES } from '@canteenq/contracts';
import {
  Lifecycle,
  installSignalHandlers,
  loadPrivateKeyFile,
  loadPublicKeyFile,
  type ReadinessCheck,
} from '@canteenq/http-common';
import { BrokerConnection, declareTopology, metrics } from '@canteenq/messaging';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { SERVICE_NAME, buildLogger } from './config/logger.js';
import { NOTIFICATION_EVENT_KEYS } from './domain/emissions.js';
import { startNotificationConsumer } from './events/consumer.js';
import { OrderAccessClient } from './services/order-access.js';
import { createRealtime } from './sockets/realtime.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const broker = new BrokerConnection({ url: env.RABBITMQ_URL, logger });
let consumer: Awaited<ReturnType<typeof startNotificationConsumer>> | undefined;
let realtime: ReturnType<typeof createRealtime> | undefined;

// Re-runs after every reconnect: topology declaration and consumer restart are both idempotent.
broker.onReady(async (conn) => {
  const ch = await conn.createChannel();
  try {
    await declareTopology(ch, [
      {
        name: QUEUES.notificationEvents,
        bindings: NOTIFICATION_EVENT_KEYS.map((routingKey) => ({
          exchange: EXCHANGES.events,
          routingKey,
        })),
      },
    ]);
  } finally {
    await ch.close();
  }
  await consumer?.stop();
  if (realtime) {
    consumer = await startNotificationConsumer(conn, { logger, emit: realtime.emit });
  }
});

const checks: ReadinessCheck[] = [{ name: 'rabbitmq', check: () => broker.check() }];

// Listen first so /health/live answers while dependencies connect.
const app = buildApp({ logger, checks, lifecycle, metrics: () => metrics.snapshot() });
const server = app.listen(env.PORT, () =>
  logger.info({ port: env.PORT }, 'notification-service listening'),
);
installSignalHandlers(lifecycle, logger, server);

async function connectDependencies(): Promise<void> {
  realtime = createRealtime({
    http: server,
    logger,
    clientOrigin: env.CLIENT_ORIGIN,
    accessPublicKey: await loadPublicKeyFile(env.JWT_PUBLIC_KEY_PATH),
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    orders: new OrderAccessClient({
      orderUrl: env.ORDER_URL,
      privateKey: await loadPrivateKeyFile(env.SERVICE_PRIVATE_KEY_PATH),
      issuer: SERVICE_NAME,
    }),
  });
  lifecycle.onShutdown('sockets', () => realtime!.close());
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
