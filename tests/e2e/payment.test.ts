import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { GATEWAY, call, createFixture, login, settle, sleep, type Fixture } from './helpers.js';

/**
 * Online payment through the gateway and the real services, with the mock provider (the default
 * in Compose and CI). The customer "paying" is a webhook signed the way the provider signs it.
 */
let admin: string;
let alice: string;
let bob: string;
let fx: Fixture;

function webhookSecret(): string {
  if (process.env['PAYMENT_WEBHOOK_SECRET']) return process.env['PAYMENT_WEBHOOK_SECRET'];
  const env = readFileSync(join(process.cwd(), '.env'), 'utf8');
  const m = /^PAYMENT_WEBHOOK_SECRET=(.*)$/m.exec(env);
  if (!m?.[1]) throw new Error('PAYMENT_WEBHOOK_SECRET missing: run `npm run env:init`');
  return m[1].trim();
}

function usesMockProvider(): boolean {
  const fromEnv = process.env['PAYMENT_PROVIDER'];
  if (fromEnv) return fromEnv === 'mock';
  try {
    const env = readFileSync(join(process.cwd(), '.env'), 'utf8');
    const m = /^PAYMENT_PROVIDER=(.*)$/m.exec(env);
    return !m?.[1] || m[1].trim() === 'mock';
  } catch {
    return true;
  }
}

async function sendWebhook(
  body: unknown,
  opts: { eventId?: string; secret?: string } = {},
): Promise<{ status: number; outcome?: string }> {
  const raw = JSON.stringify(body);
  const signature = createHmac('sha256', opts.secret ?? webhookSecret())
    .update(raw)
    .digest('hex');
  const res = await fetch(`${GATEWAY}/api/v1/payments/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': opts.eventId ?? `evt_e2e_${randomUUID().replace(/-/g, '')}`,
    },
    body: raw,
  });
  const json = (await res.json().catch(() => ({}))) as { data?: { outcome?: string } };
  return { status: res.status, ...(json.data?.outcome ? { outcome: json.data.outcome } : {}) };
}

const captured = (providerOrderId: string, paymentId: string, amount: number) => ({
  event: 'payment.captured',
  payload: {
    payment: {
      entity: {
        id: paymentId,
        order_id: providerOrderId,
        amount,
        currency: 'INR',
        status: 'captured',
      },
    },
  },
});

/** The payment record appears a moment after the order, once the saga reaches the payment step. */
async function waitForPayment(token: string, orderId: string) {
  const started = Date.now();
  for (;;) {
    const r = await call('GET', `/payments/orders/${orderId}`, token);
    if (r.status === 200 && r.body.data.state === 'CREATED') return r.body.data;
    if (Date.now() - started > 30_000) throw new Error(`no payment for ${orderId}: ${r.status}`);
    await sleep(300);
  }
}

const orderOf = async (token: string, id: string) =>
  (await call('GET', `/orders/${id}`, token)).body.data.order;

async function placeOnline(slotIndex: number): Promise<string> {
  const res = await call(
    'POST',
    '/orders',
    alice,
    {
      outletId: fx.outletId,
      slotId: fx.slotIds[slotIndex]!,
      items: [{ menuItemId: fx.itemId, qty: 2 }],
      paymentMethod: 'ONLINE',
    },
    { 'idempotency-key': randomUUID() },
  );
  expect(res.status).toBe(202);
  return res.body.data.orderId as string;
}

beforeAll(async () => {
  admin = await login('admin@canteenq.local');
  alice = await login('student1@canteenq.local');
  bob = await login('student2@canteenq.local');
  fx = await createFixture(admin, 'payment');
});

describe('online payment, end to end', () => {
  // With Razorpay test keys in .env the stack talks to the real provider, where a customer pays in
  // the browser, so this scripted flow (signed fake webhooks) only applies to the mock provider.
  it.skipIf(!usesMockProvider())(
    'holds the order until a verified payment, places it, and refunds it on cancel',
    async () => {
      const id = await placeOnline(0);
      const pay = await waitForPayment(alice, id);
      expect(pay).toMatchObject({ provider: 'mock', state: 'CREATED', currency: 'INR' });
      expect(pay.amountPaise).toBeGreaterThan(0);

      // Waiting: priced and held, but not placed and no token yet.
      const waiting = await orderOf(alice, id);
      expect(waiting).toMatchObject({
        status: 'PENDING_CHECKOUT',
        paymentMethod: 'ONLINE',
        paymentStatus: 'PENDING',
        tokenNumber: null,
        pickupCode: null,
      });
      expect(waiting.totalPaise).toBe(pay.amountPaise);

      // Someone else cannot see it, and a stranger cannot pay it with a forged webhook.
      expect((await call('GET', `/payments/orders/${id}`, bob)).status).toBe(404);
      expect(
        (
          await sendWebhook(captured(pay.providerOrderId, 'pay_x', pay.amountPaise), {
            secret: 'wrong-secret-0123456789',
          })
        ).status,
      ).toBe(401);
      const wrongAmount = await sendWebhook(captured(pay.providerOrderId, 'pay_low', 100));
      expect(wrongAmount).toMatchObject({ status: 200, outcome: 'REJECTED' });
      expect((await orderOf(alice, id)).status).toBe('PENDING_CHECKOUT');

      // The verified payment places it.
      const paymentId = `pay_e2e_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const eventId = `evt_e2e_${randomUUID().replace(/-/g, '')}`;
      const good = captured(pay.providerOrderId, paymentId, pay.amountPaise);
      expect(await sendWebhook(good, { eventId })).toMatchObject({
        status: 200,
        outcome: 'PROCESSED',
      });
      const placed = await settle(alice, id);
      expect(placed).toMatchObject({ status: 'PLACED', paymentStatus: 'CAPTURED' });
      expect(placed.tokenNumber).toBeGreaterThan(0);
      expect(placed.pickupCode).toMatch(/^[0-9A-Z]{24}$/);

      // The provider repeating itself changes nothing.
      expect(await sendWebhook(good, { eventId })).toMatchObject({
        status: 200,
        outcome: 'DUPLICATE',
      });
      expect((await orderOf(alice, id)).status).toBe('PLACED');

      // Cancelling a paid order gives the money back.
      const cancel = await call('POST', `/orders/${id}/cancel`, alice);
      expect(cancel.status).toBe(202);
      const started = Date.now();
      for (;;) {
        const o = await orderOf(alice, id);
        if (o.status === 'CANCELLED' && o.paymentStatus === 'REFUNDED') break;
        if (Date.now() - started > 30_000) {
          throw new Error(`not refunded: ${o.status} / ${o.paymentStatus}`);
        }
        await sleep(500);
      }
    },
  );

  it('a pay-at-counter order is unaffected and never opens a payment', async () => {
    const res = await call(
      'POST',
      '/orders',
      alice,
      {
        outletId: fx.outletId,
        slotId: fx.slotIds[1]!,
        items: [{ menuItemId: fx.itemId, qty: 1 }],
        paymentMethod: 'PAY_AT_COUNTER',
      },
      { 'idempotency-key': randomUUID() },
    );
    const id = res.body.data.orderId as string;
    const order = await settle(alice, id);
    expect(order).toMatchObject({ status: 'PLACED', paymentStatus: 'PAY_AT_COUNTER' });
    expect((await call('GET', `/payments/orders/${id}`, alice)).status).toBe(404);
  });
});
