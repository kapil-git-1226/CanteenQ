import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import {
  COMMAND_ROUTING_KEYS,
  EXCHANGES,
  QUEUES,
  SERVICE_SCOPES,
  type Message,
  type OutletDto,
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
import { buildApp } from '../../../services/slot-service/src/app.js';
import type { SlotContext } from '../../../services/slot-service/src/config/context.js';
import { outboxCollection } from '../../../services/slot-service/src/db/collections.js';
import { ensureIndexes } from '../../../services/slot-service/src/db/indexes.js';
import { startSlotCommandsConsumer } from '../../../services/slot-service/src/events/consumers/slot-commands.consumer.js';
import { SlotConfigModel } from '../../../services/slot-service/src/models/slot-config.model.js';
import { SlotReservationModel } from '../../../services/slot-service/src/models/slot-reservation.model.js';
import { SlotModel } from '../../../services/slot-service/src/models/slot.model.js';
import {
  createSlotServices,
  type SlotServices,
} from '../../../services/slot-service/src/services/container.js';
import { SlotReservationExpiryWorker } from '../../../services/slot-service/src/workers/reservation-expiry.worker.js';
import { mongoUri, rabbitAdminUrl, runId } from './env.js';

export const run = runId();
export const outletId = (label: string) => `o${run}${label}`;

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const logger = createLogger({
  service: 'slot-service',
  level: process.env['SLOT_TEST_LOG_LEVEL'] ?? 'silent',
});

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** `waitFor` only polls while the callback returns undefined, so map false to undefined. */
export async function waitFor<T>(fn: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(50);
  }
}

export async function connectSlotDb(): Promise<void> {
  await mongoose.connect(mongoUri('slot'), { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  await ensureIndexes();
}

export async function cleanupSlotDb(): Promise<void> {
  const outletRx = new RegExp(`^o${run}`);
  const orderRx = new RegExp(`^it${run}`);
  // Direct service calls (the concurrency tests) queue outbox events that no relay publishes.
  // Left behind, the next run's relay must publish that whole backlog before its own first reply.
  // Remove exactly this run's events: by outlet, by order, and by the slots it created.
  const slotIds = (await SlotModel.find({ outletId: outletRx }, { _id: 1 }).lean()).map((s) =>
    s._id.toString(),
  );
  await outboxCollection().deleteMany({
    $or: [
      { 'payload.payload.outletId': outletRx },
      { 'payload.correlationId': orderRx },
      { 'payload.aggregateId': { $in: slotIds } },
      { 'payload.payload.slotId': { $in: slotIds } },
    ],
  });
  await SlotModel.deleteMany({ outletId: outletRx });
  await SlotReservationModel.deleteMany({ $or: [{ outletId: outletRx }, { orderId: orderRx }] });
  await SlotConfigModel.deleteMany({ _id: outletRx });
  await mongoose.disconnect();
}

/** A fixed instant makes generation and cutoff tests deterministic: 07:30 in Asia/Kolkata. */
export const FIXED_NOW = new Date('2030-06-10T02:00:00.000Z');
export const FIXED_DATE = '2030-06-10';

export function catalogOutlet(id: string, over: Partial<OutletDto> = {}): OutletDto {
  return {
    id,
    name: 'Test Outlet',
    location: 'Block T',
    timezone: 'Asia/Kolkata',
    openTime: '08:00',
    closeTime: '10:00',
    active: true,
    configVersion: 1,
    ...over,
  };
}

export interface SlotHarness {
  app: ReturnType<typeof buildApp>;
  ctx: SlotContext;
  services: SlotServices;
  /** The fake catalog: tests add or change outlets here. */
  catalog: Map<string, OutletDto>;
  setNow: (d: Date | null) => void;
  now: () => Date;
  bearer: (role: 'student' | 'staff' | 'admin') => Promise<string>;
  serviceToken: (callerName: string, audience?: string) => Promise<string>;
  /** Register an outlet in the fake catalog and load its projection. */
  seedOutlet: (id: string, over?: Partial<OutletDto>) => Promise<OutletDto>;
}

export async function makeSlotHarness(opts: { fixedNow?: Date | null } = {}): Promise<SlotHarness> {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const caller = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const catalog = new Map<string, OutletDto>();
  let fixed: Date | null = opts.fixedNow === undefined ? FIXED_NOW : opts.fixedNow;
  const clock = () => fixed ?? new Date();

  const ctx: SlotContext = {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'slot-service',
      reservationExpiryIntervalMs: 2_000,
      reservationExpiryBatchSize: 50,
      outboxRelayIntervalMs: 500,
      slotGenerationIntervalMs: 900_000,
      slotGenerationDays: 2,
    },
    keys: {
      accessPublic: await importPublicKey(pem(access.publicKey, 'spki')),
      callerKeys: new Map<string, PublicKey>([
        ['order-service', await importPublicKey(pem(caller.publicKey, 'spki'))],
      ]),
    },
    outlets: { fetchOutlet: async (id) => catalog.get(id) ?? null },
  };
  const accessPrivate = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  const callerPrivate = await importPrivateKey(pem(caller.privateKey, 'pkcs8'));
  const services = createSlotServices(ctx, logger, clock);

  return {
    app: buildApp({ logger, checks: [], ctx, services }),
    ctx,
    services,
    catalog,
    setNow: (d) => {
      fixed = d;
    },
    now: clock,
    bearer: async (role) => {
      const { token } = await signAccessToken(
        { privateKey: accessPrivate },
        { sub: `u-${role}`, role, tv: 0 },
      );
      return `Bearer ${token}`;
    },
    serviceToken: async (callerName, audience = 'slot-service') =>
      signServiceToken(
        { issuer: callerName, privateKey: callerPrivate },
        audience,
        SERVICE_SCOPES.slotRead,
      ),
    seedOutlet: async (id, over = {}) => {
      const outlet = catalogOutlet(id, over);
      catalog.set(id, outlet);
      await services.projection.refresh(id);
      return outlet;
    },
  };
}

export interface SlotMessagingHarness {
  conn: BrokerConnection;
  expiryWorker: SlotReservationExpiryWorker;
  replies: Message[];
  publishReserve: (
    orderId: string,
    outletIdValue: string,
    slotId: string,
    expiresAt: Date,
  ) => Promise<void>;
  publishConfirm: (orderId: string) => Promise<void>;
  publishRelease: (orderId: string) => Promise<void>;
  relay: OutboxRelay;
  relayTick: () => Promise<number>;
  stop: () => Promise<void>;
}

function command(type: string, orderId: string, payload: unknown): Message {
  return {
    messageId: randomUUID(),
    kind: 'command',
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'order-service',
    correlationId: orderId,
    aggregateId: orderId,
    aggregateVersion: 1,
    payload,
  } as Message;
}

/**
 * Starts the real slot command consumer, the outbox relay and the expiry worker against the real
 * broker, plus a side consumer on `slot.#` that records every reply. Mirrors `server.ts`.
 */
export async function makeSlotMessagingHarness(
  h: SlotHarness,
  opts: { autoStartRelay?: boolean } = {},
): Promise<SlotMessagingHarness> {
  const conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
  const replyQueue = `test.slot.replies.${run}`;
  const replies: Message[] = [];
  let replyConsumer: RunningConsumer | undefined;
  let commandConsumer: RunningConsumer | undefined;

  conn.onReady(async (c) => {
    const ch = await c.createChannel();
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
        { name: replyQueue, bindings: [{ exchange: EXCHANGES.events, routingKey: 'slot.#' }] },
      ]);
      // The command queue name is fixed and shared by every run on this broker. Purge it so a
      // message left by an earlier run can never interleave with this one.
      await ch.purgeQueue(QUEUES.slotCommands);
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
    commandConsumer = await startSlotCommandsConsumer(c, {
      reservations: h.services.reservations,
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

  const expiryWorker = new SlotReservationExpiryWorker(h.services.reservations, logger, 60_000, 50);

  const send = (type: string, key: string, orderId: string, payload: unknown) =>
    publishConfirmed(conn, command(type, orderId, payload), {
      exchange: EXCHANGES.commands,
      routingKey: key,
    });

  return {
    conn,
    expiryWorker,
    replies,
    publishReserve: (orderId, outletIdValue, slotId, expiresAt) =>
      send('slot.reserve', COMMAND_ROUTING_KEYS.slotReserve, orderId, {
        orderId,
        outletId: outletIdValue,
        slotId,
        expiresAt: expiresAt.toISOString(),
      }),
    publishConfirm: (orderId) =>
      send('slot.confirm', COMMAND_ROUTING_KEYS.slotConfirm, orderId, { orderId }),
    publishRelease: (orderId) =>
      send('slot.release', COMMAND_ROUTING_KEYS.slotRelease, orderId, { orderId }),
    relay,
    relayTick: () => relay.tick(),
    stop: async () => {
      await replyConsumer?.stop();
      await commandConsumer?.stop();
      await relay.stop();
      await conn.close();
    },
  };
}
