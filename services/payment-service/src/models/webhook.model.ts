import { Schema, model, type Types } from 'mongoose';

export type WebhookStatus = 'PROCESSED' | 'IGNORED' | 'REJECTED';

/**
 * One accepted provider notification (planning.md section 4, `payments.webhooks`). Only a small,
 * sanitized summary is kept: never the raw body, card details or signatures. The unique event id
 * is what makes a repeated delivery harmless.
 */
export interface WebhookRecord {
  _id: Types.ObjectId;
  providerEventId: string;
  payloadHash: string;
  event: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amountPaise: number | null;
  status: WebhookStatus;
  note: string | null;
  receivedAt: Date;
}

const webhookSchema = new Schema<WebhookRecord>(
  {
    providerEventId: { type: String, required: true },
    payloadHash: { type: String, required: true },
    event: { type: String, required: true },
    providerOrderId: { type: String, default: null },
    providerPaymentId: { type: String, default: null },
    amountPaise: { type: Number, default: null },
    status: { type: String, required: true, enum: ['PROCESSED', 'IGNORED', 'REJECTED'] },
    note: { type: String, default: null },
    receivedAt: { type: Date, required: true },
  },
  { versionKey: false, autoIndex: false },
);

webhookSchema.index({ providerEventId: 1 }, { unique: true, name: 'event_unique' });

export const WebhookModel = model<WebhookRecord>('PaymentWebhook', webhookSchema, 'webhooks');
