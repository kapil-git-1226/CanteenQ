import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Check the provider's HMAC-SHA256 signature of the exact bytes received. This runs before the
 * body is parsed: a body that fails here is never interpreted. Constant-time comparison.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Sign a body the way the provider does. Used by tests and the mock flow, never by routes. */
export function signWebhookBody(rawBody: Buffer | string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

const paymentEntity = z.object({
  id: z.string().min(1),
  order_id: z.string().nullish(),
  amount: z.number().int().nonnegative(),
  currency: z.string(),
  status: z.string().optional(),
  error_description: z.string().nullish(),
});

const refundEntity = z.object({
  id: z.string().min(1),
  payment_id: z.string().min(1),
  amount: z.number().int().nonnegative(),
  status: z.string().optional(),
});

const webhookBodySchema = z.object({
  event: z.string().min(1).max(64),
  payload: z
    .object({
      payment: z.object({ entity: paymentEntity }).optional(),
      refund: z.object({ entity: refundEntity }).optional(),
    })
    .default({}),
});

/** A provider notification reduced to the few facts the payment logic acts on. */
export type WebhookEvent =
  | {
      kind: 'payment.captured' | 'payment.authorized' | 'payment.failed';
      eventId: string;
      providerOrderId: string | null;
      providerPaymentId: string;
      amountPaise: number;
      currency: string;
      failureDescription: string | null;
    }
  | {
      kind: 'refund.processed' | 'refund.failed';
      eventId: string;
      providerPaymentId: string;
      providerRefundId: string;
      amountPaise: number;
    }
  | { kind: 'ignored'; eventId: string; event: string };

export class WebhookParseError extends Error {}

/** Parse a verified body. The event id is the provider's header, or the body hash as a fallback. */
export function parseWebhook(rawBody: Buffer, eventIdHeader: string | undefined): WebhookEvent {
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new WebhookParseError('body is not JSON');
  }
  const parsed = webhookBodySchema.safeParse(json);
  if (!parsed.success) throw new WebhookParseError('unexpected body shape');
  const eventId =
    eventIdHeader && /^[A-Za-z0-9_-]{1,100}$/.test(eventIdHeader)
      ? eventIdHeader
      : `body_${hashBody(rawBody)}`;
  const { event, payload } = parsed.data;
  const p = payload.payment?.entity;
  const r = payload.refund?.entity;
  if (
    p &&
    (event === 'payment.captured' || event === 'payment.authorized' || event === 'payment.failed')
  ) {
    return {
      kind: event,
      eventId,
      providerOrderId: p.order_id ?? null,
      providerPaymentId: p.id,
      amountPaise: p.amount,
      currency: p.currency,
      failureDescription: p.error_description ?? null,
    };
  }
  if (r && (event === 'refund.processed' || event === 'refund.failed')) {
    return {
      kind: event,
      eventId,
      providerPaymentId: r.payment_id,
      providerRefundId: r.id,
      amountPaise: r.amount,
    };
  }
  return { kind: 'ignored', eventId, event };
}

export function hashBody(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}
