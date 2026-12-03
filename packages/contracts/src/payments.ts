import { z } from 'zod';

/** Payment states shown on an order (`paymentStatus`), planning.md section 5. */
export const PAYMENT_STATUSES = [
  'NOT_REQUIRED',
  'PAY_AT_COUNTER',
  'PAID_AT_COUNTER',
  'PENDING',
  'UNKNOWN',
  'CAPTURED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
  'REFUND_FAILED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Statuses meaning the customer's money has been received online. */
export const ONLINE_PAID_STATUSES: readonly string[] = ['CAPTURED'];

export const PAYMENT_ATTEMPT_STATES = [
  'CREATING',
  'CREATED',
  'CAPTURED',
  'FAILED',
  'UNKNOWN',
] as const;
export const paymentAttemptStateSchema = z.enum(PAYMENT_ATTEMPT_STATES);
export type PaymentAttemptState = z.infer<typeof paymentAttemptStateSchema>;

/**
 * What the browser needs to pay one order: which provider, the public key id and the provider's
 * order id. The amount comes from the order snapshot, not from anything the client sent.
 */
export const paymentDtoSchema = z.object({
  orderId: z.string(),
  attemptNo: z.number().int().positive(),
  state: paymentAttemptStateSchema,
  provider: z.enum(['razorpay', 'mock']),
  /** Public key id for the provider's checkout widget (never the secret). */
  keyId: z.string().nullable(),
  providerOrderId: z.string().nullable(),
  amountPaise: z.number().int().positive(),
  currency: z.literal('INR'),
  failureReason: z.string().nullable(),
  /** True when the customer may start a new attempt: the last one failed and none is in doubt. */
  canRetry: z.boolean(),
  refundState: z.enum(['NONE', 'PENDING', 'REFUNDED', 'FAILED', 'NEEDS_REVIEW']),
});
export type PaymentDto = z.infer<typeof paymentDtoSchema>;
