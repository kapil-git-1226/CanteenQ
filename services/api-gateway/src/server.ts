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
  },
  proxyTimeoutMs: env.PROXY_TIMEOUT_MS,
  trustProxy: env.TRUST_PROXY,
});

const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'api-gateway listening'));
installSignalHandlers(lifecycle, logger, server);
