import { readFileSync } from 'node:fs';
import {
  Lifecycle,
  createAccessTokenVerifier,
  importPrivateKey,
  importPublicKey,
  installSignalHandlers,
} from '@canteenq/http-common';
import { buildApp } from './app.js';
import { loadEnv } from './config/env.js';
import { SERVICE_NAME, buildLogger } from './config/logger.js';
import { UserStatusClient } from './services/user-status.js';

const env = loadEnv();
const logger = buildLogger(env);
const lifecycle = new Lifecycle();

const publicKey = await importPublicKey(readFileSync(env.JWT_PUBLIC_KEY_PATH, 'utf8'));
const privateKey = await importPrivateKey(readFileSync(env.SERVICE_PRIVATE_KEY_PATH, 'utf8'));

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
  targets: {
    auth: env.AUTH_URL,
    catalog: env.CATALOG_URL,
    slot: env.SLOT_URL,
    order: env.ORDER_URL,
    payment: env.PAYMENT_URL,
    notification: env.NOTIFICATION_URL,
    analytics: env.ANALYTICS_URL,
  },
  verifyAccessToken: createAccessTokenVerifier({
    publicKey,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
  }),
  userStatus: new UserStatusClient({
    authUrl: env.AUTH_URL,
    privateKey,
    issuer: SERVICE_NAME,
    audience: 'auth-service',
  }),
  rateLimits: {
    auth: { windowMs: env.RATE_LIMIT_AUTH_WINDOW_SECONDS * 1000, limit: env.RATE_LIMIT_AUTH_LIMIT },
    general: {
      windowMs: env.RATE_LIMIT_GENERAL_WINDOW_SECONDS * 1000,
      limit: env.RATE_LIMIT_GENERAL_LIMIT,
    },
    checkout: {
      windowMs: env.RATE_LIMIT_CHECKOUT_WINDOW_SECONDS * 1000,
      limit: env.RATE_LIMIT_CHECKOUT_LIMIT,
    },
    pickup: {
      windowMs: env.RATE_LIMIT_PICKUP_WINDOW_SECONDS * 1000,
      limit: env.RATE_LIMIT_PICKUP_LIMIT,
    },
    webhook: {
      windowMs: env.RATE_LIMIT_WEBHOOK_WINDOW_SECONDS * 1000,
      limit: env.RATE_LIMIT_WEBHOOK_LIMIT,
    },
  },
  proxyTimeoutMs: env.PROXY_TIMEOUT_MS,
  trustProxy: env.TRUST_PROXY,
});

const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'api-gateway listening'));
// WebSocket upgrades for `/socket.io` go to the notification service; anything else is refused.
server.on('upgrade', (req, socket, head) => {
  const upgrade = app.get('wsUpgrade') as
    ((r: typeof req, s: typeof socket, h: typeof head) => void) | undefined;
  if (upgrade && req.url?.startsWith('/socket.io')) upgrade(req, socket, head);
  else socket.destroy();
});
installSignalHandlers(lifecycle, logger, server);
