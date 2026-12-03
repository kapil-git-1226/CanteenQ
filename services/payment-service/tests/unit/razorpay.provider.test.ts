import { describe, expect, it } from 'vitest';
import { RazorpayProvider } from '../../src/providers/razorpay.provider.js';
import { ProviderRejectedError, ProviderUnavailableError } from '../../src/providers/types.js';

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function provider(respond: (seen: Seen) => Response | Promise<Response>) {
  const calls: Seen[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const seen: Seen = {
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(seen);
    return respond(seen);
  }) as unknown as typeof fetch;
  return {
    calls,
    p: new RazorpayProvider({
      keyId: 'rzp_test_abc',
      keySecret: 'shh',
      baseUrl: 'https://api.test/v1',
      fetchImpl,
    }),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('RazorpayProvider', () => {
  it('creates an order with basic auth, paise and a receipt', async () => {
    const { p, calls } = provider(() => json(200, { id: 'order_X' }));
    const r = await p.createOrder({
      receipt: 'o1-1',
      amountPaise: 3000,
      currency: 'INR',
      notes: { orderId: 'o1' },
    });
    expect(r).toEqual({ providerOrderId: 'order_X' });
    expect(calls[0]!.url).toBe('https://api.test/v1/orders');
    expect(calls[0]!.body).toMatchObject({ amount: 3000, currency: 'INR', receipt: 'o1-1' });
    expect(calls[0]!.headers['authorization']).toBe(
      `Basic ${Buffer.from('rzp_test_abc:shh').toString('base64')}`,
    );
  });

  it('treats a 4xx as a definitive refusal', async () => {
    const { p } = provider(() =>
      json(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'amount too low' } }),
    );
    await expect(
      p.createOrder({ receipt: 'r', amountPaise: 1, currency: 'INR', notes: {} }),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
  });

  it('treats 5xx, 429, 409 and network errors as "no answer", never as a refusal', async () => {
    for (const status of [500, 502, 429, 409]) {
      const { p } = provider(() => json(status, { error: { code: 'X' } }));
      await expect(
        p.createOrder({ receipt: 'r', amountPaise: 100, currency: 'INR', notes: {} }),
      ).rejects.toBeInstanceOf(ProviderUnavailableError);
    }
    const down = new RazorpayProvider({
      keyId: 'rzp_test_abc',
      keySecret: 'shh',
      fetchImpl: (async () => {
        throw new Error('ECONNRESET');
      }) as unknown as typeof fetch,
    });
    await expect(down.listOrderPayments('order_X')).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
  });

  it('refunds with the documented idempotency header and a receipt', async () => {
    const { p, calls } = provider(() => json(200, { id: 'rfnd_1', status: 'processed' }));
    const r = await p.createRefund({
      paymentId: 'pay_1',
      amountPaise: 3000,
      idempotencyKey: 'rf_pay_1',
      receipt: 'rf_pay_1',
    });
    expect(r).toEqual({ id: 'rfnd_1', status: 'processed' });
    expect(calls[0]!.url).toBe('https://api.test/v1/payments/pay_1/refund');
    expect(calls[0]!.headers['X-Refund-Idempotency']).toBe('rf_pay_1');
    expect(calls[0]!.body).toMatchObject({ amount: 3000, receipt: 'rf_pay_1' });
  });

  it('finds an earlier order and refund by receipt, so an unanswered call is not repeated', async () => {
    const { p, calls } = provider((s) =>
      s.url.includes('/orders?')
        ? json(200, { items: [{ id: 'order_found' }] })
        : json(200, {
            items: [
              { id: 'rfnd_a', receipt: 'other', status: 'processed' },
              { id: 'rfnd_b', receipt: 'rf_x', status: 'pending' },
            ],
          }),
    );
    expect(await p.findOrderByReceipt('o1-1')).toEqual({ providerOrderId: 'order_found' });
    expect(calls[0]!.url).toContain('receipt=o1-1');
    expect(await p.findRefund('pay_1', 'rf_x')).toEqual({ id: 'rfnd_b', status: 'pending' });
    expect(await p.findRefund('pay_1', 'missing')).toBeNull();
  });

  it('maps payments to paise and a known status', async () => {
    const { p } = provider(() =>
      json(200, {
        items: [
          { id: 'pay_1', order_id: 'order_X', status: 'captured', amount: 3000, currency: 'INR' },
          { id: 'pay_2', order_id: 'order_X', status: 'weird', amount: 3000, currency: 'INR' },
        ],
      }),
    );
    const list = await p.listOrderPayments('order_X');
    expect(list.map((x) => x.status)).toEqual(['captured', 'created']);
    expect(list[0]!.amountPaise).toBe(3000);
  });
});
