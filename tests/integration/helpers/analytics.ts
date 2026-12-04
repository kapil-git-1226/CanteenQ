import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { parseMessage, type Message } from '@canteenq/contracts';
import { importPrivateKey, importPublicKey, signAccessToken } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import mongoose from 'mongoose';
import { buildApp } from '../../../services/analytics-service/src/app.js';
import { ensureIndexes } from '../../../services/analytics-service/src/db/indexes.js';
import {
  CheckpointModel,
  OrderFactModel,
  PaymentFactModel,
  SlotFactModel,
} from '../../../services/analytics-service/src/models/facts.model.js';
import { createAnalyticsServices } from '../../../services/analytics-service/src/services/container.js';
import { mongoUri, runId } from './env.js';

export const run = runId();
export const outletOf = (label: string) => `o${run}${label}`;
export const NOW = new Date('2030-06-12T06:00:00.000Z');

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const logger = createLogger({ service: 'analytics-service', level: 'silent' });

const orderIds = new Set<string>();
const slotIds = new Set<string>();
let seq = 0;
/** A fresh 24-hex id, remembered so the run can clean up after itself. */
export const newId = (kind: 'order' | 'slot' = 'order'): string => {
  const id = `${run}${(seq++).toString(16).padStart(14, '0')}`.slice(0, 24).padEnd(24, '0');
  (kind === 'order' ? orderIds : slotIds).add(id);
  return id;
};

export const at = (date: string, time: string) => `${date}T${time}.000Z`;

export interface OrderSpec {
  id?: string;
  outletId: string;
  /** Local service date (YYYY-MM-DD). */
  date: string;
  /** Slot start as a UTC instant. */
  slotStart: string;
  status: string;
  version?: number;
  method?: 'PAY_AT_COUNTER' | 'ONLINE';
  paymentStatus?: string;
  total?: number;
  items?: Array<{ menuItemId: string; name: string; pricePaise: number; qty: number }>;
  created?: string;
  /** Status changes after PENDING_CHECKOUT, with their instants. */
  steps?: Array<[string, string]>;
  checkInAt?: string | null;
}

/** An order lifecycle event as the order service publishes it, validated by the real contract. */
export function orderMessage(s: OrderSpec, occurredAt = NOW): Message {
  const id = s.id ?? newId();
  const created = s.created ?? s.slotStart;
  const type = `order.${
    { PLACED: 'confirmed', FAILED: 'failed', CANCELLED: 'cancelled' }[s.status] ??
    s.status.toLowerCase()
  }`;
  return parseMessage({
    messageId: randomUUID(),
    kind: 'event',
    type,
    version: 1,
    occurredAt: occurredAt.toISOString(),
    producer: 'order-service',
    correlationId: id,
    aggregateId: id,
    aggregateVersion: s.version ?? 1,
    payload: {
      orderId: id,
      userId: 'u-test',
      outletId: s.outletId,
      slotId: 'slot-test',
      serviceDate: s.date,
      status: s.status,
      tokenNumber: s.status === 'FAILED' ? null : 1,
      totalPaise: s.total ?? 3000,
      items: s.items ?? [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 1500, qty: 2 }],
      failureReason: null,
      version: s.version ?? 1,
      slotStartsAt: s.slotStart,
      slotEndsAt: new Date(Date.parse(s.slotStart) + 15 * 60_000).toISOString(),
      paymentMethod: s.method ?? 'PAY_AT_COUNTER',
      paymentStatus: s.paymentStatus ?? 'PAY_AT_COUNTER',
      createdAt: created,
      checkInAt: s.checkInAt ?? null,
      history: [
        { status: 'PENDING_CHECKOUT', at: created },
        ...(s.steps ?? []).map(([status, when]) => ({ status, at: when })),
      ],
    },
  });
}

export const paymentMessage = (
  type: 'payment.captured' | 'payment.refunded',
  orderId: string,
  amountPaise: number,
  outletId?: string,
): Message =>
  parseMessage({
    messageId: randomUUID(),
    kind: 'event',
    type,
    version: 1,
    occurredAt: NOW.toISOString(),
    producer: 'payment-service',
    correlationId: orderId,
    aggregateId: orderId,
    aggregateVersion: 1,
    payload:
      type === 'payment.captured'
        ? {
            orderId,
            attemptId: 'att1',
            attemptNo: 1,
            amountPaise,
            state: 'CAPTURED',
            ...(outletId ? { outletId } : {}),
          }
        : { orderId, refundId: 'rf1', amountPaise, state: 'REFUNDED' },
  });

export function slotMessage(o: {
  id?: string;
  outletId: string;
  date: string;
  capacity?: number;
  booked: number;
  version: number;
}): Message {
  const id = o.id ?? newId('slot');
  return parseMessage({
    messageId: randomUUID(),
    kind: 'event',
    type: 'slot.updated',
    version: 1,
    occurredAt: NOW.toISOString(),
    producer: 'slot-service',
    correlationId: id,
    aggregateId: id,
    aggregateVersion: o.version,
    payload: {
      slotId: id,
      outletId: o.outletId,
      serviceDate: o.date,
      capacity: o.capacity ?? 10,
      held: 0,
      booked: o.booked,
      status: 'open',
      version: o.version,
    },
  });
}

export async function connectAnalyticsDb(): Promise<void> {
  await mongoose.connect(mongoUri('analytics'), {
    serverSelectionTimeoutMS: 5_000,
    autoIndex: false,
  });
  await ensureIndexes();
}

/** Remove everything this run created. */
export async function cleanupAnalyticsDb(): Promise<void> {
  const prefix = new RegExp(`^o${run}`);
  const orders = [...orderIds];
  await OrderFactModel.deleteMany({ $or: [{ outletId: prefix }, { orderId: { $in: orders } }] });
  await PaymentFactModel.deleteMany({ orderId: { $in: orders } });
  await SlotFactModel.deleteMany({ outletId: prefix });
  await CheckpointModel.deleteMany({});
  await mongoose.disconnect();
}

export async function makeAnalyticsHarness() {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const priv = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  const services = createAnalyticsServices(30, () => NOW);
  const app = buildApp({
    logger,
    checks: [],
    routes: {
      analytics: services.analytics,
      accessPublicKey: await importPublicKey(pem(access.publicKey, 'spki')),
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
    },
  });
  return {
    app,
    services,
    projector: services.projector,
    bearer: async (role: 'student' | 'staff' | 'admin') => {
      const { token } = await signAccessToken({ privateKey: priv }, { sub: 'u1', role, tv: 0 });
      return `Bearer ${token}`;
    },
  };
}

export type AnalyticsHarness = Awaited<ReturnType<typeof makeAnalyticsHarness>>;
