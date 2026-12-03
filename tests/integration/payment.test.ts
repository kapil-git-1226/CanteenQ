import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signWebhookBody } from '../../services/payment-service/src/domain/webhook.js';
import { AttemptModel } from '../../services/payment-service/src/models/attempt.model.js';
import { RefundModel } from '../../services/payment-service/src/models/refund.model.js';
import { WebhookModel } from '../../services/payment-service/src/models/webhook.model.js';
import {
  PAY_NOW,
  WEBHOOK_SECRET,
  cleanupPaymentDb,
  connectPaymentDb,
  makePaymentHarness,
  newOrderId,
  userOf,
  type PaymentHarness,
} from './helpers/payment.js';

let h: PaymentHarness;
beforeAll(async () => {
  await connectPaymentDb();
  h = await makePaymentHarness();
});
afterAll(cleanupPaymentDb);
beforeEach(() => {
  h.setNow(PAY_NOW);
  h.provider.createScript = [];
  h.provider.refundScript = [];
  h.provider.lookupDown = false;
});

const countOf = (orderId: string, type: string) => h.events(orderId, type).then((e) => e.length);

/** An order whose customer has paid: initiated, then a verified captured webhook. */
async function paid(over: { amountPaise?: number } = {}) {
  const orderId = await h.initiate(over);
  const a = (await h.latest(orderId))!;
  const res = await h.webhook(h.capturedEvent(a.providerOrderId!, `pay_${orderId}`));
  expect(res.status).toBe(200);
  return { orderId, providerOrderId: a.providerOrderId!, paymentId: `pay_${orderId}` };
}

describe('starting a payment', () => {
  it('records the intent, creates the provider order once, and says so', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    expect(a).toMatchObject({ state: 'CREATED', attemptNo: 1, amountPaise: 3000 });
    expect(a.providerOrderId).toBe(`order_${orderId}-1`);
    expect(h.provider.createCalls).toBe(1);
    expect(await countOf(orderId, 'payment.initiated')).toBe(1);
  });

  it('answers a repeated command with the current state, without a second attempt', async () => {
    const orderId = await h.initiate({});
    const calls = h.provider.createCalls;
    await h.initiate({ orderId });
    expect(await AttemptModel.countDocuments({ orderId })).toBe(1);
    expect(h.provider.createCalls).toBe(calls);
    expect(await countOf(orderId, 'payment.initiated')).toBe(2);
  });

  it('a definite refusal from the provider fails the attempt', async () => {
    h.provider.createScript = ['reject'];
    const orderId = await h.initiate({});
    expect(await h.latest(orderId)).toMatchObject({
      state: 'FAILED',
      failureReason: 'PROVIDER_REJECTED',
    });
    expect(await countOf(orderId, 'payment.failed')).toBe(1);
  });

  it('does not create a provider order for a checkout that has already expired', async () => {
    const before = h.provider.createCalls;
    const orderId = await h.initiate({ expiresInMs: -1_000 });
    expect(await h.latest(orderId)).toMatchObject({
      state: 'FAILED',
      failureReason: 'CHECKOUT_EXPIRED',
    });
    expect(h.provider.createCalls).toBe(before);
  });
});

describe('a provider call with no answer', () => {
  it('looks the provider up and adopts its order instead of creating a second one', async () => {
    h.provider.createScript = ['lost'];
    const before = h.provider.createCalls;
    const orderId = await h.initiate({});
    expect(await h.latest(orderId)).toMatchObject({ state: 'CREATING', providerCalls: 1 });
    expect(await countOf(orderId, 'payment.initiated')).toBe(0);

    h.advance(5_000);
    await h.payments.reconcileOnce(10);
    const a = (await h.latest(orderId))!;
    expect(a.state).toBe('CREATED');
    expect(a.providerOrderId).toBe(`order_${orderId}-1`);
    expect(h.provider.createCalls - before).toBe(1);
    expect(await countOf(orderId, 'payment.initiated')).toBe(1);
  });

  it('creates it again only after the lookup shows the provider has nothing', async () => {
    h.provider.createScript = ['timeout'];
    const before = h.provider.createCalls;
    const orderId = await h.initiate({});
    h.advance(5_000);
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'CREATED' });
    expect(h.provider.createCalls - before).toBe(2);
  });

  it('never creates blindly while the lookup itself is down', async () => {
    h.provider.createScript = ['lost'];
    const before = h.provider.createCalls;
    const orderId = await h.initiate({});
    h.provider.lookupDown = true;
    for (let i = 0; i < 2; i += 1) {
      h.advance(10_000);
      await h.payments.reconcileOnce(10);
    }
    expect(h.provider.createCalls - before).toBe(1);
    expect((await h.latest(orderId))!.state).not.toBe('CAPTURED');
  });

  it('flags the attempt for review after bounded tries, and stops calling', async () => {
    h.provider.createScript = ['timeout', 'timeout', 'timeout', 'timeout'];
    const before = h.provider.createCalls;
    const orderId = await h.initiate({});
    for (let i = 0; i < 4; i += 1) {
      h.advance(10_000);
      await h.payments.reconcileOnce(10);
    }
    expect(await h.latest(orderId)).toMatchObject({ state: 'UNKNOWN' });
    expect(await countOf(orderId, 'payment.unknown')).toBe(1);
    expect(h.provider.createCalls - before).toBe(3);
  });
});

describe('webhooks', () => {
  it('a verified capture marks the attempt captured and announces it once', async () => {
    const { orderId } = await paid();
    expect(await h.latest(orderId)).toMatchObject({ state: 'CAPTURED' });
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
  });

  it('a repeated delivery changes nothing', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    const event = h.capturedEvent(a.providerOrderId!, `pay_${orderId}`);
    const eventId = `evt_dup_${orderId}`;
    expect((await h.webhook(event, { eventId })).body.data.outcome).toBe('PROCESSED');
    expect((await h.webhook(event, { eventId })).body.data.outcome).toBe('DUPLICATE');
    // The same payment under a new event id is also recognised.
    expect((await h.webhook(event)).body.data.outcome).toBe('IGNORED');
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
    expect(await WebhookModel.countDocuments({ providerEventId: eventId })).toBe(1);
  });

  it('rejects a wrong signature, a tampered body and a missing signature, and does nothing', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    const event = h.capturedEvent(a.providerOrderId!, `pay_${orderId}`);
    expect((await h.webhook(event, { secret: 'not-the-secret-0123456789' })).status).toBe(401);
    expect((await h.webhook(event, { signature: 'a'.repeat(64) })).status).toBe(401);
    const forged = h.capturedEvent(a.providerOrderId!, `pay_${orderId}`, 1);
    const good = await h.webhook(event);
    expect(good.status).toBe(200);
    // A signature for one body does not authorise another.
    const raw = Buffer.from(JSON.stringify(forged));
    const res = await request(h.app)
      .post('/api/v1/payments/webhook')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signWebhookBody(JSON.stringify(event), WEBHOOK_SECRET))
      .send(raw.toString('utf8'));
    expect(res.status).toBe(401);
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
  });

  it('refuses to act on an amount or currency that does not match the attempt', async () => {
    const orderId = await h.initiate({ amountPaise: 3000 });
    const a = (await h.latest(orderId))!;
    const low = await h.webhook(h.capturedEvent(a.providerOrderId!, 'pay_low', 100));
    expect(low.body.data.outcome).toBe('REJECTED');
    const usd = await h.webhook(h.capturedEvent(a.providerOrderId!, 'pay_usd', 3000, 'USD'));
    expect(usd.body.data.outcome).toBe('REJECTED');
    expect(await h.latest(orderId)).toMatchObject({
      state: 'CREATED',
      reviewReason: 'AMOUNT_MISMATCH',
    });
    expect(await countOf(orderId, 'payment.captured')).toBe(0);
  });

  it('acknowledges events for orders it does not know, and events it does not act on', async () => {
    const unknown = await h.webhook(h.capturedEvent('order_nobody', 'pay_x'));
    expect(unknown.status).toBe(200);
    expect(unknown.body.data.outcome).toBe('IGNORED');
    const other = await h.webhook({ event: 'order.paid', payload: {} });
    expect(other.status).toBe(200);
    expect(other.body.data.outcome).toBe('IGNORED');
  });

  it('answers a body that is not JSON with 400, after the signature check', async () => {
    const raw = Buffer.from('definitely not json');
    const res = await request(h.app)
      .post('/api/v1/payments/webhook')
      .set('x-razorpay-signature', signWebhookBody(raw, WEBHOOK_SECRET))
      .send(raw.toString('utf8'));
    expect(res.status).toBe(400);
  });

  it('a failed payment fails the attempt, and the same order can still be paid after', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    await h.webhook(h.failedEvent(a.providerOrderId!, 'pay_f1'));
    expect(await h.latest(orderId)).toMatchObject({ state: 'FAILED' });
    expect(await countOf(orderId, 'payment.failed')).toBe(1);
    await h.webhook(h.capturedEvent(a.providerOrderId!, 'pay_f2'));
    expect(await h.latest(orderId)).toMatchObject({ state: 'CAPTURED' });
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
  });
});

describe('reconciliation without a webhook', () => {
  it('finds a captured payment the provider holds', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_polled', status: 'captured' });
    h.advance(6_000);
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({
      state: 'CAPTURED',
      providerPaymentId: 'pay_polled',
    });
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
  });

  it('captures an authorized payment, then sees it captured', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_auth', status: 'authorized' });
    h.advance(6_000);
    await h.payments.reconcileOnce(10);
    expect(h.provider.captureCalls).toContain('pay_auth');
    h.advance(6_000);
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'CAPTURED' });
  });

  it('fails an attempt when the provider shows only failed payments', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_bad', status: 'failed' });
    h.advance(6_000);
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'FAILED' });
  });

  it('ignores a provider amount that does not match', async () => {
    const orderId = await h.initiate({});
    const a = (await h.latest(orderId))!;
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_small', status: 'captured' }, 100);
    h.advance(6_000);
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'CREATED' });
    expect(await countOf(orderId, 'payment.captured')).toBe(0);
  });

  it('keeps asking after the checkout deadline, so a late payment is still seen', async () => {
    const orderId = await h.initiate({ expiresInMs: 60_000 });
    const a = (await h.latest(orderId))!;
    h.advance(10 * 60_000); // well past the deadline, inside the grace window
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_late', status: 'captured' });
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'CAPTURED' });
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
  });

  it('stops asking once the grace window has passed', async () => {
    const orderId = await h.initiate({ expiresInMs: 60_000 });
    const a = (await h.latest(orderId))!;
    h.advance(60 * 60_000);
    h.provider.addPayment(a.providerOrderId!, { id: 'pay_ancient', status: 'captured' });
    await h.payments.reconcileOnce(10);
    expect(await h.latest(orderId)).toMatchObject({ state: 'CREATED' });
  });
});

describe('refunds', () => {
  it('refunds the captured payment once, however often it is asked', async () => {
    const { orderId, paymentId } = await paid();
    await h.refund(orderId);
    await h.refund(orderId);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.countDocuments({ orderId })).toBe(1);
    expect(h.provider.refunds.get(`rf_${paymentId}`)).toBeTruthy();
    const refund = (await RefundModel.findOne({ orderId }).lean())!;
    expect(refund).toMatchObject({ state: 'PROCESSED', amountPaise: 3000 });
    // The second command repeats the outcome for the order service, which may have missed it.
    expect(await countOf(orderId, 'payment.refunded')).toBeGreaterThanOrEqual(1);
  });

  it('does nothing when nothing was captured', async () => {
    const orderId = await h.initiate({});
    await h.refund(orderId);
    expect(await RefundModel.countDocuments({ orderId })).toBe(0);
  });

  it('after a refund whose answer was lost, asks the provider and does not refund twice', async () => {
    const { orderId, paymentId } = await paid();
    h.provider.refundScript = ['lost'];
    const before = h.provider.refundCalls;
    await h.refund(orderId);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'PENDING' });
    h.advance(5_000);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'PROCESSED' });
    expect(h.provider.refundCalls - before).toBe(1);
    expect(h.provider.refunds.has(`rf_${paymentId}`)).toBe(true);
    expect(await countOf(orderId, 'payment.refunded')).toBe(1);
  });

  it('retries a refund the provider never received, after checking it has none', async () => {
    const { orderId } = await paid();
    h.provider.refundScript = ['timeout'];
    const before = h.provider.refundCalls;
    await h.refund(orderId);
    await h.payments.reconcileOnce(10);
    h.advance(5_000);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'PROCESSED' });
    expect(h.provider.refundCalls - before).toBe(2);
  });

  it('sends a refund that never gets an answer to a person, and says so to the order', async () => {
    const { orderId } = await paid();
    h.provider.refundScript = ['timeout', 'timeout', 'timeout'];
    await h.refund(orderId);
    for (let i = 0; i < 4; i += 1) {
      await h.payments.reconcileOnce(10);
      h.advance(10_000);
    }
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'NEEDS_REVIEW' });
    const failed = await h.events(orderId, 'payment.refund_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.payload.payload['reasonCode']).toBe('NEEDS_REVIEW');
  });

  it('reports a refusal from the provider as a failed refund', async () => {
    const { orderId } = await paid();
    h.provider.refundScript = ['reject'];
    await h.refund(orderId);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'FAILED' });
    expect(await countOf(orderId, 'payment.refund_failed')).toBe(1);
  });

  it('a pending refund settles when the provider reports it processed', async () => {
    const { orderId, paymentId } = await paid();
    h.provider.refundScript = ['pending'];
    await h.refund(orderId);
    await h.payments.reconcileOnce(10);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'PENDING' });
    const ok = await h.webhook({
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_p', payment_id: paymentId, amount: 3000 } } },
    });
    expect(ok.status).toBe(200);
    expect(await RefundModel.findOne({ orderId })).toMatchObject({ state: 'PROCESSED' });
    expect(await countOf(orderId, 'payment.refunded')).toBe(1);
  });

  it('refunds a second payment on the same order without telling the order service', async () => {
    const { orderId, providerOrderId } = await paid();
    const res = await h.webhook(h.capturedEvent(providerOrderId, 'pay_twice'));
    expect(res.status).toBe(200);
    await h.payments.reconcileOnce(10);
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
    const extra = await RefundModel.findOne({ providerPaymentId: 'pay_twice' }).lean();
    expect(extra).toMatchObject({ state: 'PROCESSED', orderVisible: false });
    expect(await countOf(orderId, 'payment.refunded')).toBe(0);
    // The payment the order relies on is untouched.
    expect(await RefundModel.countDocuments({ orderId, providerPaymentId: `pay_${orderId}` })).toBe(
      0,
    );
  });
});

describe('retry', () => {
  const alice = userOf('alice');

  /** An order whose first attempt failed and which is still waiting for payment. */
  async function failedOrder() {
    const orderId = await h.initiate({ userId: alice });
    const a = (await h.latest(orderId))!;
    await h.webhook(h.failedEvent(a.providerOrderId!, `pay_${orderId}`));
    h.awaiting(orderId, alice);
    return orderId;
  }
  const retry = async (orderId: string, user = alice, role: 'student' | 'staff' = 'student') =>
    request(h.app)
      .post(`/api/v1/payments/orders/${orderId}/retry`)
      .set('Authorization', await h.bearer(role, user));

  it('starts a new attempt after a failure, while the order is still waiting', async () => {
    const orderId = await failedOrder();
    const res = await retry(orderId);
    expect(res.status).toBe(202);
    expect(await h.latest(orderId)).toMatchObject({ attemptNo: 2, state: 'CREATED' });
    expect(await countOf(orderId, 'payment.initiated')).toBe(2);
  });

  it('refuses while an attempt is open, in doubt or paid', async () => {
    const open = await h.initiate({ userId: alice });
    h.awaiting(open, alice);
    const res = await retry(open);
    expect(res.status).toBe(409);
    expect(res.body.error.details.reason).toBe('PAYMENT_NOT_RETRYABLE');

    const done = await paid();
    h.awaiting(done.orderId, alice);
    expect((await retry(done.orderId)).status).toBe(409);
    expect(await AttemptModel.countDocuments({ orderId: done.orderId })).toBe(1);
  });

  it('refuses when the order is no longer waiting for payment, or has too little time', async () => {
    const orderId = await failedOrder();
    h.orders.states.set(orderId, { ...h.orders.states.get(orderId)!, awaitingPayment: false });
    const gone = await retry(orderId);
    expect(gone.status).toBe(409);
    expect(gone.body.error.details.reason).toBe('ORDER_NOT_AWAITING_PAYMENT');

    h.awaiting(orderId, alice, 30_000);
    expect((await retry(orderId)).status).toBe(409);
    expect(await AttemptModel.countDocuments({ orderId })).toBe(1);
  });

  it('is unavailable, not wrong, when the order service cannot be reached', async () => {
    const orderId = await failedOrder();
    h.orders.down = true;
    try {
      expect((await retry(orderId)).status).toBe(503);
    } finally {
      h.orders.down = false;
    }
  });

  it('hides other customers orders, and is for students only', async () => {
    const orderId = await failedOrder();
    expect((await retry(orderId, userOf('mallory'))).status).toBe(404);
    expect((await retry(orderId, alice, 'staff')).status).toBe(403);
  });

  it('two simultaneous retries start exactly one new attempt', async () => {
    const orderId = await failedOrder();
    const [a, b] = await Promise.all([retry(orderId), retry(orderId)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(await AttemptModel.countDocuments({ orderId })).toBe(2);
  });

  it('a payment captured on the first attempt after a retry began is not charged twice', async () => {
    const orderId = await failedOrder();
    const first = (await AttemptModel.findOne({ orderId, attemptNo: 1 }).lean())!;
    await retry(orderId);
    const second = (await h.latest(orderId))!;
    await h.webhook(h.capturedEvent(second.providerOrderId!, 'pay_second'));
    await h.webhook(h.capturedEvent(first.providerOrderId!, 'pay_first'));
    await h.payments.reconcileOnce(10);
    expect(await countOf(orderId, 'payment.captured')).toBe(1);
    expect(await RefundModel.findOne({ providerPaymentId: 'pay_first' })).toMatchObject({
      orderVisible: false,
      state: 'PROCESSED',
    });
  });
});

describe('reading a payment', () => {
  const get = async (orderId: string, auth?: string) => {
    const r = request(h.app).get(`/api/v1/payments/orders/${orderId}`);
    return auth ? r.set('Authorization', auth) : r;
  };

  it('shows the owner what the checkout widget needs, and nothing secret', async () => {
    const orderId = await h.initiate({ userId: userOf('alice') });
    const res = await get(orderId, await h.bearer('student', userOf('alice')));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      orderId,
      state: 'CREATED',
      provider: 'razorpay',
      keyId: 'rzp_test_fake',
      providerOrderId: `order_${orderId}-1`,
      amountPaise: 3000,
      canRetry: false,
      refundState: 'NONE',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/secret/i);
  });

  it('says the same for a missing payment and for someone elses', async () => {
    const orderId = await h.initiate({ userId: userOf('alice') });
    const other = await get(orderId, await h.bearer('student', userOf('mallory')));
    const missing = await get(newOrderId(), await h.bearer('student', userOf('mallory')));
    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(other.body.error.message).toBe(missing.body.error.message);
  });

  it('lets an admin look, and requires a login', async () => {
    const orderId = await h.initiate({ userId: userOf('alice') });
    expect((await get(orderId, await h.bearer('admin', 'someone'))).status).toBe(200);
    expect((await get(orderId)).status).toBe(401);
  });

  it('shows a failed attempt as retryable and a refund as pending', async () => {
    const orderId = await h.initiate({ userId: userOf('alice') });
    const a = (await h.latest(orderId))!;
    await h.webhook(h.failedEvent(a.providerOrderId!, 'pay_v1'));
    const res = await get(orderId, await h.bearer('student', userOf('alice')));
    expect(res.body.data).toMatchObject({ state: 'FAILED', canRetry: true });

    const paidOrder = await paid();
    h.provider.refundScript = ['timeout'];
    await h.refund(paidOrder.orderId);
    await h.payments.reconcileOnce(10);
    const refunding = await get(paidOrder.orderId, await h.bearer('admin', 'ops'));
    expect(refunding.body.data.refundState).toBe('PENDING');
  });
});
