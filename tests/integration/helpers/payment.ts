import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import {
  importPrivateKey,
  importPublicKey,
  runInTransaction,
  signAccessToken,
} from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import mongoose from 'mongoose';
import request from 'supertest';
import { buildApp } from '../../../services/payment-service/src/app.js';
import { outboxCollection } from '../../../services/payment-service/src/db/collections.js';
import { ensureIndexes } from '../../../services/payment-service/src/db/indexes.js';
import { signWebhookBody } from '../../../services/payment-service/src/domain/webhook.js';
import {
  AttemptModel,
  type AttemptRecord,
} from '../../../services/payment-service/src/models/attempt.model.js';
import { RefundModel } from '../../../services/payment-service/src/models/refund.model.js';
import { WebhookModel } from '../../../services/payment-service/src/models/webhook.model.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
  type PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
} from '../../../services/payment-service/src/providers/types.js';
import { PaymentEventsService } from '../../../services/payment-service/src/services/events.service.js';
import type {
  OrderCheckoutSource,
  OrderCheckoutState,
} from '../../../services/payment-service/src/services/order-client.js';
import { PaymentService } from '../../../services/payment-service/src/services/payment.service.js';
import { mongoUri, runId } from './env.js';

export const run = runId();
export const WEBHOOK_SECRET = 'integration-webhook-secret-0123456789';
export const PAY_NOW = new Date('2030-06-10T02:00:00.000Z');
export const userOf = (label: string) => `u${run}${label}`;
export const newOrderId = (): string => randomBytes(12).toString('hex');

type CreateMode = 'ok' | 'reject' | 'timeout' | 'lost';
type RefundMode = 'ok' | 'pending' | 'reject' | 'timeout' | 'lost';

/**
 * A scriptable stand-in for the payment provider. `lost` means the provider did the work but the
 * answer never arrived; `timeout` means it never did the work. Those are the two ambiguous cases
 * the service must tell apart by asking the provider, not by guessing.
 */
export class FakeProvider implements PaymentProvider {
  readonly name = 'razorpay' as const;
  readonly publicKeyId = 'rzp_test_fake';
  createScript: CreateMode[] = [];
  refundScript: RefundMode[] = [];
  /** receipt -> provider order id */
  orders = new Map<string, string>();
  /** provider order id -> payments the provider holds */
  payments = new Map<string, ProviderPayment[]>();
  /** receipt -> refund the provider holds */
  refunds = new Map<string, ProviderRefund & { paymentId: string }>();
  createCalls = 0;
  refundCalls = 0;
  captureCalls: string[] = [];
  lookupDown = false;

  async createOrder(i: { receipt: string }): Promise<{ providerOrderId: string }> {
    this.createCalls += 1;
    const mode = this.createScript.shift() ?? 'ok';
    if (mode === 'reject') throw new ProviderRejectedError('BAD_REQUEST_ERROR', 'refused');
    if (mode === 'timeout') throw new ProviderUnavailableError('timeout');
    const id = `order_${i.receipt}`;
    this.orders.set(i.receipt, id);
    if (mode === 'lost') throw new ProviderUnavailableError('response lost');
    return { providerOrderId: id };
  }

  async findOrderByReceipt(receipt: string): Promise<{ providerOrderId: string } | null> {
    if (this.lookupDown) throw new ProviderUnavailableError('lookup down');
    const id = this.orders.get(receipt);
    return id ? { providerOrderId: id } : null;
  }

  async listOrderPayments(providerOrderId: string): Promise<ProviderPayment[]> {
    if (this.lookupDown) throw new ProviderUnavailableError('lookup down');
    return this.payments.get(providerOrderId) ?? [];
  }

  async capturePayment(paymentId: string): Promise<void> {
    this.captureCalls.push(paymentId);
    for (const list of this.payments.values()) {
      for (const p of list) if (p.id === paymentId) p.status = 'captured';
    }
  }

  async createRefund(i: {
    paymentId: string;
    receipt: string;
    idempotencyKey: string;
  }): Promise<ProviderRefund> {
    this.refundCalls += 1;
    const mode = this.refundScript.shift() ?? 'ok';
    if (mode === 'reject') throw new ProviderRejectedError('BAD_REQUEST_ERROR', 'refused');
    if (mode === 'timeout') throw new ProviderUnavailableError('timeout');
    // Like the real provider, the same idempotency key never makes a second refund.
    const done = this.refunds.get(i.idempotencyKey) ?? {
      id: `rfnd_${i.receipt}`,
      status: mode === 'pending' ? ('pending' as const) : ('processed' as const),
      paymentId: i.paymentId,
    };
    this.refunds.set(i.receipt, done);
    if (mode === 'lost') throw new ProviderUnavailableError('response lost');
    return { id: done.id, status: done.status };
  }

  async findRefund(_paymentId: string, receipt: string): Promise<ProviderRefund | null> {
    if (this.lookupDown) throw new ProviderUnavailableError('lookup down');
    const r = this.refunds.get(receipt);
    return r ? { id: r.id, status: r.status } : null;
  }

  /** Put a payment on a provider order, as if the customer had paid. */
  addPayment(
    providerOrderId: string,
    p: Partial<ProviderPayment> & { id: string; status: ProviderPayment['status'] },
    amountPaise = 3000,
  ): void {
    const list = this.payments.get(providerOrderId) ?? [];
    list.push({
      orderId: providerOrderId,
      amountPaise,
      currency: 'INR',
      failureDescription: null,
      ...p,
    });
    this.payments.set(providerOrderId, list);
  }
}

export class FakeOrders implements OrderCheckoutSource {
  states = new Map<string, OrderCheckoutState>();
  down = false;
  async get(orderId: string): Promise<OrderCheckoutState | null> {
    if (this.down) throw new Error('order service down');
    return this.states.get(orderId) ?? null;
  }
}

const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const logger = createLogger({
  service: 'payment-service',
  level: process.env['PAYMENT_TEST_LOG_LEVEL'] ?? 'silent',
});

export interface OutboxDoc {
  payload: { type: string; kind: string; payload: Record<string, unknown> };
}

export async function connectPaymentDb(): Promise<void> {
  await mongoose.connect(mongoUri('payment'), {
    serverSelectionTimeoutMS: 5_000,
    autoIndex: false,
  });
  await ensureIndexes();
}

const orderIds = new Set<string>();

/** Remove everything this run created. */
export async function cleanupPaymentDb(): Promise<void> {
  const ids = [...orderIds];
  await outboxCollection().deleteMany({ 'payload.correlationId': { $in: ids } });
  await AttemptModel.deleteMany({ orderId: { $in: ids } });
  await RefundModel.deleteMany({ orderId: { $in: ids } });
  await WebhookModel.deleteMany({ providerEventId: new RegExp(`^evt_${run}`) });
  await mongoose.disconnect();
}

export async function makePaymentHarness(overrides: { maxProviderCalls?: number } = {}) {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const priv = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  const provider = new FakeProvider();
  const orders = new FakeOrders();
  let fixed = PAY_NOW;
  const clock = () => fixed;
  const events = new PaymentEventsService(outboxCollection());
  const payments = new PaymentService(
    provider,
    events,
    orders,
    {
      pollGapMs: 5_000,
      lateGraceMs: 1_800_000,
      maxProviderCalls: overrides.maxProviderCalls ?? 3,
      leaseMs: 30_000,
    },
    logger,
    clock,
  );
  const app = buildApp({
    logger,
    checks: [],
    routes: {
      payments,
      webhookSecret: WEBHOOK_SECRET,
      accessPublicKey: await importPublicKey(pem(access.publicKey, 'spki')),
      issuer: 'canteenq-auth',
      audience: 'canteenq-api',
    },
  });

  const latest = (orderId: string) =>
    AttemptModel.findOne({ orderId }).sort({ attemptNo: -1 }).lean<AttemptRecord>().exec();

  const h = {
    app,
    provider,
    orders,
    payments,
    latest,
    now: clock,
    setNow: (d: Date) => {
      fixed = d;
    },
    advance: (ms: number) => {
      fixed = new Date(fixed.getTime() + ms);
    },
    bearer: async (role: 'student' | 'staff' | 'admin', sub: string) => {
      const { token } = await signAccessToken({ privateKey: priv }, { sub, role, tv: 0 });
      return `Bearer ${token}`;
    },
    /** The order service's `payment.initiate`, then the provider call that follows it. */
    initiate: async (o: {
      orderId?: string;
      userId?: string;
      amountPaise?: number;
      expiresInMs?: number;
    }) => {
      const orderId = o.orderId ?? newOrderId();
      orderIds.add(orderId);
      await runInTransaction((s) =>
        payments.initiate(
          {
            orderId,
            userId: o.userId ?? userOf('alice'),
            outletId: `o${run}`,
            amountPaise: o.amountPaise ?? 3000,
            expiresAt: new Date(fixed.getTime() + (o.expiresInMs ?? 600_000)).toISOString(),
          },
          s,
        ),
      );
      const creating = await AttemptModel.findOne({ orderId, state: 'CREATING' }).lean();
      if (creating) await payments.progressAttempt(creating._id.toString());
      return orderId;
    },
    refund: async (orderId: string) => {
      await runInTransaction((s) => payments.requestRefund(orderId, 'test', s));
    },
    events: async (orderId: string, type: string) =>
      (await outboxCollection()
        .find({ 'payload.correlationId': orderId, 'payload.type': type })
        .toArray()) as unknown as OutboxDoc[],
    /** Send a webhook the way the provider does: raw bytes, HMAC header, event id header. */
    webhook: (body: unknown, o: { eventId?: string; secret?: string; signature?: string } = {}) => {
      const raw = Buffer.from(JSON.stringify(body));
      const req = request(app)
        .post('/api/v1/payments/webhook')
        .set('content-type', 'application/json')
        .set(
          'x-razorpay-signature',
          o.signature ?? signWebhookBody(raw, o.secret ?? WEBHOOK_SECRET),
        )
        .set('x-razorpay-event-id', o.eventId ?? `evt_${run}${randomBytes(6).toString('hex')}`);
      // A string, not a Buffer: superagent would JSON-serialise a Buffer sent as application/json.
      return req.send(raw.toString('utf8'));
    },
    /** A provider order the customer pays, as the provider reports it. */
    capturedEvent: (
      providerOrderId: string,
      paymentId: string,
      amount = 3000,
      currency = 'INR',
    ) => ({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: providerOrderId,
            amount,
            currency,
            status: 'captured',
          },
        },
      },
    }),
    failedEvent: (providerOrderId: string, paymentId: string) => ({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: providerOrderId,
            amount: 3000,
            currency: 'INR',
            status: 'failed',
            error_description: 'card declined',
          },
        },
      },
    }),
    awaiting: (orderId: string, userId = userOf('alice'), deadlineInMs = 300_000) => {
      orders.states.set(orderId, {
        orderId,
        userId,
        status: 'PENDING_CHECKOUT',
        paymentMethod: 'ONLINE',
        paymentStatus: 'PENDING',
        totalPaise: 3000,
        awaitingPayment: true,
        deadline: new Date(fixed.getTime() + deadlineInMs).toISOString(),
      });
    },
  };
  return h;
}

export type PaymentHarness = Awaited<ReturnType<typeof makePaymentHarness>>;
