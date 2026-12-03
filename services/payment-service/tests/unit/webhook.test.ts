import { describe, expect, it } from 'vitest';
import {
  WebhookParseError,
  hashBody,
  parseWebhook,
  signWebhookBody,
  verifyWebhookSignature,
} from '../../src/domain/webhook.js';

const SECRET = 's'.repeat(32);
const body = (o: unknown) => Buffer.from(JSON.stringify(o));

const captured = {
  event: 'payment.captured',
  payload: {
    payment: {
      entity: {
        id: 'pay_1',
        order_id: 'order_1',
        amount: 3000,
        currency: 'INR',
        status: 'captured',
      },
    },
  },
};

describe('webhook signature', () => {
  it('accepts the signature of the exact bytes received', () => {
    const raw = body(captured);
    expect(verifyWebhookSignature(raw, signWebhookBody(raw, SECRET), SECRET)).toBe(true);
  });

  it('rejects a changed body, a wrong secret, and a missing or malformed signature', () => {
    const raw = body(captured);
    const sig = signWebhookBody(raw, SECRET);
    const tampered = body({ ...captured, event: 'payment.failed' });
    expect(verifyWebhookSignature(tampered, sig, SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, signWebhookBody(raw, 'other'.repeat(8)), SECRET)).toBe(
      false,
    );
    expect(verifyWebhookSignature(raw, undefined, SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, 'not-hex', SECRET)).toBe(false);
    expect(verifyWebhookSignature(raw, sig.slice(2), SECRET)).toBe(false);
  });

  it('does not treat re-serialised JSON as the same bytes', () => {
    const raw = Buffer.from('{"event":"payment.captured","payload":{}}');
    const sig = signWebhookBody(raw, SECRET);
    const spaced = Buffer.from('{"event": "payment.captured", "payload": {}}');
    expect(verifyWebhookSignature(spaced, sig, SECRET)).toBe(false);
  });
});

describe('parseWebhook', () => {
  it('reads a captured payment and uses the provider event id', () => {
    const e = parseWebhook(body(captured), 'evt_123');
    expect(e).toEqual({
      kind: 'payment.captured',
      eventId: 'evt_123',
      providerOrderId: 'order_1',
      providerPaymentId: 'pay_1',
      amountPaise: 3000,
      currency: 'INR',
      failureDescription: null,
    });
  });

  it('falls back to a hash of the body when the event id header is missing or odd', () => {
    const raw = body(captured);
    expect(parseWebhook(raw, undefined).eventId).toBe(`body_${hashBody(raw)}`);
    expect(parseWebhook(raw, 'bad id!').eventId).toBe(`body_${hashBody(raw)}`);
  });

  it('reads refund events', () => {
    const e = parseWebhook(
      body({
        event: 'refund.processed',
        payload: { refund: { entity: { id: 'rfnd_1', payment_id: 'pay_1', amount: 3000 } } },
      }),
      'evt_9',
    );
    expect(e).toMatchObject({
      kind: 'refund.processed',
      providerPaymentId: 'pay_1',
      providerRefundId: 'rfnd_1',
    });
  });

  it('ignores events it does not act on, and rejects bodies that are not what it expects', () => {
    expect(parseWebhook(body({ event: 'order.paid', payload: {} }), 'e1').kind).toBe('ignored');
    expect(() => parseWebhook(Buffer.from('not json'), 'e1')).toThrow(WebhookParseError);
    expect(() => parseWebhook(body({ nope: true }), 'e1')).toThrow(WebhookParseError);
  });
});
