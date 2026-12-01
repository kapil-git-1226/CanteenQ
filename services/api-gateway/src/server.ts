import { Lifecycle, installSignalHandlers } from '@canteenq/http-common';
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
