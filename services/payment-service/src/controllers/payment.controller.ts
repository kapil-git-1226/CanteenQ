import { getAuth, AppError } from '@canteenq/http-common';
import { metrics } from '@canteenq/messaging';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import {
  WebhookParseError,
  hashBody,
  parseWebhook,
  verifyWebhookSignature,
} from '../domain/webhook.js';
import type { PaymentService } from '../services/payment.service.js';

const orderParam = z.object({ orderId: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid order id') });

export class PaymentController {
  constructor(
    private readonly payments: PaymentService,
    private readonly webhookSecret: string,
  ) {}

  view: RequestHandler = async (req, res) => {
    const { orderId } = orderParam.parse(req.params);
    const auth = getAuth(res);
    const data = await this.payments.view(orderId, { sub: auth.sub, role: auth.role });
    res.json({ success: true, data });
  };

  /** A page of captured payments for rebuilding the analytics projection. */
  snapshots: RequestHandler = async (req, res) => {
    const after = typeof req.query['after'] === 'string' ? req.query['after'] : null;
    if (after !== null && !/^[0-9a-f]{24}$/i.test(after)) {
      throw AppError.validation('invalid cursor');
    }
    const limit = Math.min(500, Math.max(1, Number(req.query['limit'] ?? 200) || 200));
    const page = await this.payments.listSnapshotPage(after, limit);
    res.json({
      success: true,
      data: page,
      meta: { next: page.length === limit ? page[page.length - 1]!.id : null },
    });
  };

  retry: RequestHandler = async (req, res) => {
    const { orderId } = orderParam.parse(req.params);
    await this.payments.retry(orderId, getAuth(res).sub);
    res.status(202).json({ success: true, data: { orderId, accepted: true } });
  };

  /**
   * Provider notifications. The body is the raw bytes: the signature is checked on exactly what
   * was received, before anything is parsed. No JWT here; the signature is the credential.
   */
  webhook: RequestHandler = async (req, res) => {
    const raw = req.body as unknown;
    if (!Buffer.isBuffer(raw) || raw.length === 0) {
      throw AppError.validation('Expected a raw request body');
    }
    const signature = req.header('x-razorpay-signature');
    if (!verifyWebhookSignature(raw, signature, this.webhookSecret)) {
      metrics.inc('payment_webhooks_total', { outcome: 'bad_signature' });
      throw new AppError('UNAUTHENTICATED', 'Invalid webhook signature', {
        reason: 'INVALID_SIGNATURE',
      });
    }
    let event;
    try {
      event = parseWebhook(raw, req.header('x-razorpay-event-id'));
    } catch (err) {
      if (err instanceof WebhookParseError) {
        metrics.inc('payment_webhooks_total', { outcome: 'malformed' });
        throw AppError.validation('Unrecognised webhook body');
      }
      throw err;
    }
    const outcome = await this.payments.handleWebhook(event, hashBody(raw));
    // Duplicates, ignored events and rejected amounts are all acknowledged: the provider must not
    // keep retrying something that retrying cannot change.
    res.json({ success: true, data: { received: true, outcome } });
  };
}
