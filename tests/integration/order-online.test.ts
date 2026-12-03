import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { SERVICE_SCOPES, type ServiceScope } from '@canteenq/contracts';
import { importPrivateKey, importPublicKey, signServiceToken } from '@canteenq/http-common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderModel } from '../../services/order-service/src/models/order.model.js';
import { SagaModel } from '../../services/order-service/src/models/saga.model.js';
import {
  FIXED_NOW,
  cleanupOrderDb,
  connectOrderDb,
  fakeSlot,
  makeOrderHarness,
  outletId,
  sampleItems,
  userId,
  type OrderHarness,
} from './helpers/order.js';

let h: OrderHarness;
let alice: string;
let paymentKey: Awaited<ReturnType<typeof importPrivateKey>>;
const OUT = outletId('online');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();

beforeAll(async () => {
  await connectOrderDb();
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  paymentKey = await importPrivateKey(pem(pair.privateKey, 'pkcs8'));
  h = await makeOrderHarness({
    callerKeys: new Map([['payment-service', await importPublicKey(pem(pair.publicKey, 'spki'))]]),
  });
  alice = await h.bearer('student', userId('alice'));
  h.slots.set(slotId, fakeSlot(slotId, OUT));
});
afterAll(cleanupOrderDb);
beforeEach(() => h.setNow(FIXED_NOW));

const checkout = async (method: 'ONLINE' | 'PAY_AT_COUNTER' = 'ONLINE'): Promise<string> => {
  const res = await request(h.app)
    .post('/api/v1/orders')
    .set('Authorization', alice)
    .set('Idempotency-Key', randomUUID())
    .send({
      outletId: OUT,
      slotId,
      items: [{ menuItemId: 'm1', qty: 2 }],
      paymentMethod: method,
    });
  expect(res.status).toBe(202);
  return res.body.data.orderId as string;
};
const order = (id: string) => OrderModel.findById(id).lean();
const saga = (id: string) => SagaModel.findOne({ orderId: id }).sort({ _id: -1 }).lean();
const types = async (id: string) => (await h.commandsFor(id)).map((c) => c.payload.type as string);
const count = async (id: string, type: string) => (await h.commandsFor(id, type)).length;

/** Slot and stock held; the saga now waits for the customer to pay. */
async function waitingForPayment(): Promise<string> {
  const id = await checkout();
  await h.slotReserved(id);
  await h.invReserved(id, sampleItems());
  return id;
}
const captured = (id: string) => h.reply(id, { type: 'payment.captured' });

async function placedOnline(): Promise<string> {
  const id = await waitingForPayment();
  await captured(id);
  await h.reply(id, { type: 'slot.confirmed' });
  await h.reply(id, { type: 'inventory.confirmed' });
  expect((await order(id))!.status).toBe('PLACED');
  return id;
}

describe('online checkout', () => {
  it('holds the slot and stock, then asks for payment with the price snapshot amount', async () => {
    const id = await waitingForPayment();
    const [cmd] = await h.commandsFor(id, 'payment.initiate');
    expect(cmd!.payload.payload).toMatchObject({
      orderId: id,
      userId: userId('alice'),
      amountPaise: 3000,
      currency: 'INR',
      operationId: `${id}:payment-initiate`,
    });
    expect(await types(id)).not.toContain('slot.confirm');
    expect(await saga(id)).toMatchObject({ state: 'RUNNING', step: 'PAYMENT' });
    expect(await order(id)).toMatchObject({
      status: 'PENDING_CHECKOUT',
      paymentStatus: 'PENDING',
      totalPaise: 3000,
    });
  });

  it('is PLACED only after a captured payment and both confirmations', async () => {
    const id = await waitingForPayment();
    await h.reply(id, { type: 'slot.confirmed' });
    await h.reply(id, { type: 'inventory.confirmed' });
    expect((await order(id))!.status).toBe('PENDING_CHECKOUT');

    await captured(id);
    expect((await types(id)).filter((t) => t.endsWith('.confirm')).sort()).toEqual([
      'inventory.confirm',
      'slot.confirm',
    ]);
    expect(await order(id)).toMatchObject({
      status: 'PENDING_CHECKOUT',
      paymentStatus: 'CAPTURED',
    });
    await h.reply(id, { type: 'slot.confirmed' });
    expect((await order(id))!.status).toBe('PENDING_CHECKOUT');
    await h.reply(id, { type: 'inventory.confirmed' });
    const o = await order(id);
    expect(o).toMatchObject({ status: 'PLACED', paymentStatus: 'CAPTURED' });
    expect(o!.tokenNumber).toBeGreaterThan(0);
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(1);
  });

  it('a failed payment keeps the order waiting and can still be followed by a good one', async () => {
    const id = await waitingForPayment();
    await h.reply(id, { type: 'payment.failed' });
    expect(await order(id)).toMatchObject({ status: 'PENDING_CHECKOUT', paymentStatus: 'FAILED' });
    await h.reply(id, { type: 'payment.initiated' });
    expect((await order(id))!.paymentStatus).toBe('PENDING');
    await captured(id);
    expect((await order(id))!.paymentStatus).toBe('CAPTURED');
    expect((await saga(id))!.step).toBe('CONFIRM');
  });

  it('keeps asking the payment service while waiting, with the same operation id', async () => {
    const id = await waitingForPayment();
    h.setNow(new Date(FIXED_NOW.getTime() + 20_000));
    await h.recovery.tick();
    const sent = await h.commandsFor(id, 'payment.initiate');
    expect(sent).toHaveLength(2);
    expect(sent[0]!.payload.payload['operationId']).toBe(sent[1]!.payload.payload['operationId']);
  });

  it('a duplicate captured reply after the order is placed changes nothing', async () => {
    const id = await placedOnline();
    await captured(id);
    expect(await count(id, 'payment.refund')).toBe(0);
    expect(await order(id)).toMatchObject({ status: 'PLACED', paymentStatus: 'CAPTURED' });
  });

  it('a counter order ignores payment replies, even a late capture after it failed', async () => {
    const id = await checkout('PAY_AT_COUNTER');
    await h.reply(id, { type: 'payment.captured' });
    expect((await saga(id))!.step).toBe('RESERVE_SLOT');
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_FULL' });
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('FAILED');
    await h.reply(id, { type: 'payment.captured' });
    expect(await count(id, 'payment.refund')).toBe(0);
    expect((await order(id))!.paymentStatus).toBe('PAY_AT_COUNTER');
  });
});

describe('money that must go back', () => {
  it('an unpaid checkout past its deadline releases everything and refunds nothing', async () => {
    const id = await waitingForPayment();
    h.setNow(new Date(FIXED_NOW.getTime() + 601_000));
    await h.recovery.tick();
    expect(await order(id)).toMatchObject({
      status: 'COMPENSATING',
      failureReason: 'CHECKOUT_TIMEOUT',
    });
    expect(await count(id, 'payment.refund')).toBe(0);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect(await order(id)).toMatchObject({ status: 'FAILED', paymentStatus: 'PENDING' });
  });

  it('a payment captured after the order failed is refunded once, and never rebooks', async () => {
    const id = await waitingForPayment();
    h.setNow(new Date(FIXED_NOW.getTime() + 601_000));
    await h.recovery.tick();
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect((await order(id))!.status).toBe('FAILED');

    await captured(id);
    await captured(id); // a duplicate delivery
    expect(await count(id, 'payment.refund')).toBe(1);
    const [refund] = await h.commandsFor(id, 'payment.refund');
    expect(refund!.payload.payload['operationId']).toBe(`${id}:payment-refund`);
    const o = await order(id);
    expect(o).toMatchObject({ status: 'FAILED', paymentStatus: 'REFUND_PENDING' });
    expect(o!.tokenNumber ?? null).toBeNull();
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(0);

    await h.reply(id, { type: 'payment.refunded' });
    expect((await order(id))!.paymentStatus).toBe('REFUNDED');
  });

  it('a payment captured while the checkout is being undone is refunded once', async () => {
    const id = await waitingForPayment();
    await h.reply(id, { type: 'slot.expired' });
    expect((await order(id))!.status).toBe('COMPENSATING');
    await captured(id);
    await captured(id);
    expect(await count(id, 'payment.refund')).toBe(1);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    expect(await order(id)).toMatchObject({ status: 'FAILED', paymentStatus: 'REFUND_PENDING' });
  });

  it('a capture followed by a failed confirmation is refunded and the order never places', async () => {
    const id = await waitingForPayment();
    await captured(id);
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_CLOSED' });
    expect(await order(id)).toMatchObject({
      status: 'COMPENSATING',
      paymentStatus: 'REFUND_PENDING',
    });
    expect(await count(id, 'payment.refund')).toBe(1);
    expect((await types(id)).filter((t) => t.endsWith('.release')).sort()).toEqual([
      'inventory.release',
      'slot.release',
    ]);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    const o = await order(id);
    expect(o).toMatchObject({ status: 'FAILED', failureReason: 'RESERVATION_EXPIRED' });
    expect(o!.tokenNumber ?? null).toBeNull();
    expect(await h.eventsFor(id, 'order.confirmed')).toHaveLength(0);
    await h.reply(id, { type: 'payment.refunded' });
    expect((await order(id))!.paymentStatus).toBe('REFUNDED');
  });

  it('cancelling a paid online order refunds it', async () => {
    const id = await placedOnline();
    const res = await request(h.app)
      .post(`/api/v1/orders/${id}/cancel`)
      .set('Authorization', alice);
    expect(res.status).toBe(202);
    expect(await count(id, 'payment.refund')).toBe(1);
    expect(await order(id)).toMatchObject({
      status: 'CANCEL_PENDING',
      paymentStatus: 'REFUND_PENDING',
    });
    // Repeating the cancel does not ask for a second refund.
    await request(h.app).post(`/api/v1/orders/${id}/cancel`).set('Authorization', alice);
    expect(await count(id, 'payment.refund')).toBe(1);
    await h.reply(id, { type: 'slot.released' });
    await h.reply(id, { type: 'inventory.released' });
    await h.reply(id, { type: 'payment.refunded' });
    expect(await order(id)).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
  });

  it('cancelling a counter order asks for no refund', async () => {
    const id = await checkout('PAY_AT_COUNTER');
    await h.driveToPlaced(id);
    await request(h.app).post(`/api/v1/orders/${id}/cancel`).set('Authorization', alice);
    expect(await count(id, 'payment.refund')).toBe(0);
  });

  it('refund outcomes only move forward, and a failed refund can still be resolved', async () => {
    const id = await waitingForPayment();
    await captured(id);
    await h.reply(id, { type: 'slot.reservation_failed', reasonCode: 'SLOT_CLOSED' });
    await h.reply(id, { type: 'payment.refund_failed' });
    expect((await order(id))!.paymentStatus).toBe('REFUND_FAILED');
    await h.reply(id, { type: 'payment.refunded' });
    expect((await order(id))!.paymentStatus).toBe('REFUNDED');
    await h.reply(id, { type: 'payment.refund_failed' });
    expect((await order(id))!.paymentStatus).toBe('REFUNDED');
  });

  it('a refund outcome does not change the order version staff compare against', async () => {
    const id = await placedOnline();
    const before = (await order(id))!.version;
    await h.reply(id, { type: 'payment.refunded' });
    expect((await order(id))!.version).toBe(before);
  });
});

describe('the internal checkout read', () => {
  const read = async (id: string, scope: ServiceScope = SERVICE_SCOPES.orderCheckout) => {
    const token = await signServiceToken(
      { issuer: 'payment-service', privateKey: paymentKey },
      'order-service',
      scope,
    );
    return request(h.app).get(`/internal/orders/${id}/checkout`).set('x-service-token', token);
  };

  it('tells the payment service whether the order is waiting for payment, and until when', async () => {
    const id = await waitingForPayment();
    const res = await read(id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      orderId: id,
      userId: userId('alice'),
      status: 'PENDING_CHECKOUT',
      paymentMethod: 'ONLINE',
      totalPaise: 3000,
      awaitingPayment: true,
    });
    expect(new Date(res.body.data.deadline).getTime()).toBe(FIXED_NOW.getTime() + 600_000);
    await captured(id);
    expect((await read(id)).body.data.awaitingPayment).toBe(false);
  });

  it('refuses callers without a service token, or with the wrong scope', async () => {
    const id = await waitingForPayment();
    expect((await request(h.app).get(`/internal/orders/${id}/checkout`)).status).toBe(401);
    expect((await read(id, SERVICE_SCOPES.orderAccess)).status).toBe(403);
    expect((await read(hex())).status).toBe(404);
  });
});
