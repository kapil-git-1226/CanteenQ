import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import {
  COMMAND_ROUTING_KEYS,
  EXCHANGES,
  QUEUES,
  SERVICE_SCOPES,
  type Message,
} from '@canteenq/contracts';
import {
  importPrivateKey,
  importPublicKey,
  signAccessToken,
  signServiceToken,
  type PublicKey,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  OutboxRelay,
  declareTopology,
  publishConfirmed,
  startConsumer,
  type RunningConsumer,
} from '@canteenq/messaging';
import mongoose from 'mongoose';
import { buildApp } from '../../../services/catalog-service/src/app.js';
import type { CatalogContext } from '../../../services/catalog-service/src/config/context.js';
import { outboxCollection } from '../../../services/catalog-service/src/db/collections.js';
import { ensureIndexes } from '../../../services/catalog-service/src/db/indexes.js';
import { startInventoryCommandsConsumer } from '../../../services/catalog-service/src/events/consumers/inventory-commands.consumer.js';
import { InventoryModel } from '../../../services/catalog-service/src/models/inventory.model.js';
import { MenuItemModel } from '../../../services/catalog-service/src/models/menu-item.model.js';
import { OutletModel } from '../../../services/catalog-service/src/models/outlet.model.js';
import { ReservationModel } from '../../../services/catalog-service/src/models/reservation.model.js';
import { InventoryRepository } from '../../../services/catalog-service/src/repositories/inventory.repository.js';
import { MenuItemRepository } from '../../../services/catalog-service/src/repositories/menu-item.repository.js';
import { OutletRepository } from '../../../services/catalog-service/src/repositories/outlet.repository.js';
import { ReservationRepository } from '../../../services/catalog-service/src/repositories/reservation.repository.js';
import { CatalogEventsService } from '../../../services/catalog-service/src/services/events.service.js';
import { InventoryService } from '../../../services/catalog-service/src/services/inventory.service.js';
import { ReservationExpiryWorker } from '../../../services/catalog-service/src/workers/reservation-expiry.worker.js';
import { mongoUri, rabbitAdminUrl, runId } from './env.js';

export const run = runId();
export const outletId = (label: string) => `o${run}${label}`;

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const logger = createLogger({
  service: 'catalog-service',
  level: process.env.CATALOG_TEST_LOG_LEVEL ?? 'silent',
});

export async function connectCatalogDb(): Promise<void> {
  await mongoose.connect(mongoUri('catalog'), {
    serverSelectionTimeoutMS: 5_000,
    autoIndex: false,
  });
  await ensureIndexes();
}

export async function cleanupCatalogDb(): Promise<void> {
  const outletRx = new RegExp(`^o${run}`);
  const orderRx = new RegExp(`^it${run}`);
  await MenuItemModel.deleteMany({ outletId: outletRx });
  await InventoryModel.deleteMany({ outletId: outletRx });
  await ReservationModel.deleteMany({ $or: [{ outletId: outletRx }, { orderId: orderRx }] });
  await OutletModel.deleteMany({ _id: outletRx });
  await mongoose.disconnect();
}

export interface Harness {
  app: ReturnType<typeof buildApp>;
  ctx: CatalogContext;
  bearer: (role: 'student' | 'staff' | 'admin', outletIdForStaff?: string) => Promise<string>;
  serviceToken: (callerName: string, audience?: string) => Promise<string>;
}

export async function makeHarness(): Promise<Harness> {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const caller = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ctx: CatalogContext = {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'catalog-service',
      reservationExpiryIntervalMs: 2_000,
      reservationExpiryBatchSize: 50,
      outboxRelayIntervalMs: 500,
    },
    keys: {
      accessPublic: await importPublicKey(pem(access.publicKey, 'spki')),
      callerKeys: new Map<string, PublicKey>([
        ['slot-service', await importPublicKey(pem(caller.publicKey, 'spki'))],
      ]),
    },
  };
  const accessPrivate = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  const callerPrivate = await importPrivateKey(pem(caller.privateKey, 'pkcs8'));

  return {
    app: buildApp({ logger, checks: [], ctx }),
    ctx,
    bearer: async (role, outletIdForStaff) => {
      const { token } = await signAccessToken(
        { privateKey: accessPrivate },
        {
          sub: `u-${role}`,
          role,
          tv: 0,
          ...(outletIdForStaff ? { outletId: outletIdForStaff } : {}),
        },
      );
      return `Bearer ${token}`;
    },
    serviceToken: async (callerName, audience = 'catalog-service') =>
      signServiceToken(
        { issuer: callerName, privateKey: callerPrivate },
        audience,
        SERVICE_SCOPES.catalogRead,
      ),
  };
}

export interface MessagingHarness {
  conn: BrokerConnection;
  inventoryService: InventoryService;
  expiryWorker: ReservationExpiryWorker;
  replies: Message[];
  publishReserve: (
    orderId: string,
    outletIdValue: string,
    serviceDate: string,
    items: { menuItemId: string; qty: number }[],
    expiresAt: Date,
    correlationId?: string,
  ) => Promise<void>;
  publishConfirm: (orderId: string, correlationId?: string) => Promise<void>;
  publishRelease: (orderId: string, correlationId?: string) => Promise<void>;
  relayTick: () => Promise<number>;
  relay: OutboxRelay;
  stop: () => Promise<void>;
}

function envelope(
  kind: 'command',
  type: string,
  aggregateId: string,
  payload: unknown,
  correlationId?: string,
): Message {
  return {
    messageId: randomUUID(),
    kind,
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'order-service',
    correlationId: correlationId ?? aggregateId,
    aggregateId,
    aggregateVersion: 1,
    payload,
  } as Message;
}

/**
 * Starts the real catalog command consumer, the outbox relay and the expiry worker against the
 * real broker, plus a side consumer bound to `inventory.#` that collects every reply for
 * assertions. Mirrors production wiring (`server.ts`) exactly, so these tests exercise the actual
 * saga-facing surface, not a stand-in.
 */
export async function makeMessagingHarness(
  opts: { autoStartRelay?: boolean } = {},
): Promise<MessagingHarness> {
  const conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
  const replyQueue = `test.catalog.replies.${run}`;
  const replies: Message[] = [];
  let replyConsumer: RunningConsumer | undefined;
  let commandConsumer: RunningConsumer | undefined;

  const inventoryService = new InventoryService(
    new OutletRepository(),
    new MenuItemRepository(),
    new InventoryRepository(),
    new ReservationRepository(),
  );
  const events = new CatalogEventsService(outboxCollection());

  conn.onReady(async (c) => {
    const ch = await c.createChannel();
    try {
      await declareTopology(ch, [
        {
          name: QUEUES.catalogCommands,
          bindings: [
            { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryReserve },
            { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryConfirm },
            { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryRelease },
          ],
        },
        { name: replyQueue, bindings: [{ exchange: EXCHANGES.events, routingKey: 'inventory.#' }] },
      ]);
      // `catalog.commands.v1` is the real production queue name, shared by every test run
      // against this broker. Purge it so a poison message left behind by an earlier (possibly
      // already-fixed) bug can never block or interleave with the current run's messages.
      await ch.purgeQueue(QUEUES.catalogCommands);
    } finally {
      await ch.close();
    }
    await replyConsumer?.stop();
    replyConsumer = await startConsumer(c, {
      queue: replyQueue,
      logger,
      handler: async (message) => {
        replies.push(message);
      },
    });
    await commandConsumer?.stop();
    commandConsumer = await startInventoryCommandsConsumer(c, {
      inventoryService,
      events,
      logger,
    });
  });
  await conn.start();

  const relay = new OutboxRelay({
    collection: outboxCollection(),
    connection: conn,
    logger,
    intervalMs: 100,
  });
  if (opts.autoStartRelay ?? true) relay.start();

  const expiryWorker = new ReservationExpiryWorker(
    new ReservationRepository(),
    new InventoryRepository(),
    events,
    logger,
    60_000, // the test drives expiry manually via tick(); the timer is not exercised
    50,
  );

  return {
    conn,
    inventoryService,
    expiryWorker,
    replies,
    publishReserve: (orderId, outletIdValue, serviceDate, items, expiresAt, correlationId) =>
      publishConfirmed(
        conn,
        envelope(
          'command',
          'inventory.reserve',
          orderId,
          {
            orderId,
            outletId: outletIdValue,
            serviceDate,
            items,
            expiresAt: expiresAt.toISOString(),
          },
          correlationId,
        ),
        { exchange: EXCHANGES.commands, routingKey: COMMAND_ROUTING_KEYS.inventoryReserve },
      ),
    publishConfirm: (orderId, correlationId) =>
      publishConfirmed(
        conn,
        envelope('command', 'inventory.confirm', orderId, { orderId }, correlationId),
        {
          exchange: EXCHANGES.commands,
          routingKey: COMMAND_ROUTING_KEYS.inventoryConfirm,
        },
      ),
    publishRelease: (orderId, correlationId) =>
      publishConfirmed(
        conn,
        envelope('command', 'inventory.release', orderId, { orderId }, correlationId),
        {
          exchange: EXCHANGES.commands,
          routingKey: COMMAND_ROUTING_KEYS.inventoryRelease,
        },
      ),
    relayTick: () => relay.tick(),
    relay,
    stop: async () => {
      await replyConsumer?.stop();
      await commandConsumer?.stop();
      await relay.stop();
      await conn.close();
    },
  };
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(50);
  }
}
