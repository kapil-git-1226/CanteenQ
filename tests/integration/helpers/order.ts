import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { SlotDto } from '@canteenq/contracts';
import {
  importPrivateKey,
  importPublicKey,
  runInTransaction,
  signAccessToken,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import { buildApp } from '../../../services/order-service/src/app.js';
import type { OrderContext } from '../../../services/order-service/src/config/context.js';
import { outboxCollection } from '../../../services/order-service/src/db/collections.js';
import type { PricedItem } from '../../../services/order-service/src/domain/saga.js';
import type { IncomingReply } from '../../../services/order-service/src/services/saga.service.js';
import {
  createOrderServices,
  type OrderServices,
} from '../../../services/order-service/src/services/container.js';
import { SagaRecoveryWorker } from '../../../services/order-service/src/workers/saga-recovery.worker.js';
import { FIXED_NOW, PICKUP_SECRET } from './order-base.js';

export * from './order-base.js';

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const logger = createLogger({
  service: 'order-service',
  level: process.env['ORDER_TEST_LOG_LEVEL'] ?? 'silent',
});

/** An outbox row as stored: the envelope sits under `payload`, the message body under that. */
export interface OutboxDoc {
  payload: { type: string; kind: string; payload: Record<string, unknown> };
}

export interface OrderHarness {
  app: ReturnType<typeof buildApp>;
  ctx: OrderContext;
  services: OrderServices;
  recovery: SagaRecoveryWorker;
  /** The fake slot service: tests register slots here. */
  slots: Map<string, SlotDto>;
  failSlotLookups: { on: boolean };
  setNow: (d: Date) => void;
  now: () => Date;
  bearer: (
    role: 'student' | 'staff' | 'admin',
    sub: string,
    staffOutlet?: string,
  ) => Promise<string>;
  commandsFor: (orderId: string, type?: string) => Promise<OutboxDoc[]>;
  eventsFor: (orderId: string, type: string) => Promise<OutboxDoc[]>;
  reply: (orderId: string, r: IncomingReply) => Promise<void>;
  slotReserved: (orderId: string) => Promise<void>;
  invReserved: (orderId: string, items: PricedItem[]) => Promise<void>;
  driveToPlaced: (orderId: string, items?: PricedItem[]) => Promise<void>;
}

export const sampleItems = (): PricedItem[] => [
  { menuItemId: 'm1', name: 'Samosa', pricePaise: 1500, qty: 2 },
];

export async function makeOrderHarness(
  opts: {
    fixedNow?: Date;
    overrides?: Partial<OrderContext['config']>;
    callerKeys?: NonNullable<OrderContext['keys']['callerKeys']>;
  } = {},
): Promise<OrderHarness> {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const slots = new Map<string, SlotDto>();
  const failSlotLookups = { on: false };
  let fixed = opts.fixedNow ?? FIXED_NOW;
  const clock = () => fixed;
  const ctx: OrderContext = {
    config: {
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
      serviceName: 'order-service',
      pickupCodeSecret: PICKUP_SECRET,
      outboxRelayIntervalMs: 500,
      checkoutDeadlineMs: 600_000,
      checkoutMinRemainingMs: 60_000,
      sagaStepTimeoutMs: 15_000,
      sagaMaxAttempts: 3,
      sagaPollIntervalMs: 1_000,
      sagaBatchSize: 50,
      // Generous by default: tests leave outbox rows unrelayed on purpose. Fault tests lower these.
      outboxMaxPending: 1_000_000,
      outboxMaxAgeMs: 3_600_000_000,
      sagaStaleMs: 900_000,
      sagaWatchdogIntervalMs: 30_000,
      noShowGraceMs: 900_000,
      noShowIntervalMs: 30_000,
      ...opts.overrides,
    },
    keys: {
      accessPublic: await importPublicKey(pem(access.publicKey, 'spki')),
      ...(opts.callerKeys ? { callerKeys: opts.callerKeys } : {}),
    },
    slots: {
      getSlot: async (id) => {
        if (failSlotLookups.on) throw new Error('slot service down');
        return slots.get(id) ?? null;
      },
    },
  };
  const priv = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  const services = createOrderServices(ctx, clock);
  const recovery = new SagaRecoveryWorker(
    services.sagas,
    services.saga,
    logger,
    1_000,
    ctx.config.sagaBatchSize,
    30_000,
    clock,
  );
  const outbox = () => outboxCollection();
  const find = async (orderId: string, extra: Record<string, unknown>) =>
    (await outbox()
      .find({ 'payload.correlationId': orderId, ...extra })
      .toArray()) as unknown as OutboxDoc[];
  const reply = (orderId: string, r: IncomingReply) =>
    runInTransaction((s) => services.saga.handleReply(r, orderId, s));
  return {
    app: buildApp({ logger, checks: [], ctx, services }),
    ctx,
    services,
    recovery,
    slots,
    failSlotLookups,
    setNow: (d) => {
      fixed = d;
    },
    now: clock,
    bearer: async (role, sub, staffOutlet) => {
      const { token } = await signAccessToken(
        { privateKey: priv },
        { sub, role, tv: 0, ...(staffOutlet ? { outletId: staffOutlet } : {}) },
      );
      return `Bearer ${token}`;
    },
    commandsFor: (orderId, type) =>
      find(orderId, { 'payload.kind': 'command', ...(type ? { 'payload.type': type } : {}) }),
    eventsFor: (orderId, type) => find(orderId, { 'payload.kind': 'event', 'payload.type': type }),
    reply,
    slotReserved: (id) => reply(id, { type: 'slot.reserved' }),
    invReserved: (id, items) =>
      reply(id, {
        type: 'inventory.reserved',
        items,
        totalPaise: items.reduce((n, i) => n + i.pricePaise * i.qty, 0),
      }),
    driveToPlaced: async (id, items = sampleItems()) => {
      await reply(id, { type: 'slot.reserved' });
      await reply(id, {
        type: 'inventory.reserved',
        items,
        totalPaise: items.reduce((n, i) => n + i.pricePaise * i.qty, 0),
      });
      await reply(id, { type: 'slot.confirmed' });
      await reply(id, { type: 'inventory.confirmed' });
    },
  };
}
