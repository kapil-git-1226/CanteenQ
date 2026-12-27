import { z } from 'zod';
import { cartItemSchema } from './messaging.js';
import { outletIdSchema } from './auth.js';

/**
 * Order lifecycle (planning.md section 5). Phase 4 drives PENDING_CHECKOUT, COMPENSATING, FAILED,
 * PLACED, CANCEL_PENDING and CANCELLED. The kitchen states are listed now so clients and events do
 * not change shape when the kitchen board arrives.
 */
export const ORDER_STATUSES = [
  'PENDING_CHECKOUT',
  'COMPENSATING',
  'FAILED',
  'PLACED',
  'CANCEL_PENDING',
  'CANCELLED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'PICKED_UP',
  'NO_SHOW',
] as const;
export const orderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof orderStatusSchema>;

/** Statuses after which nothing further happens from the checkout saga. */
export const SETTLED_CHECKOUT_STATUSES: readonly OrderStatus[] = ['PLACED', 'FAILED'];

const serviceDateLike = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const PAYMENT_METHODS = ['PAY_AT_COUNTER', 'ONLINE'] as const;
export const paymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/** Why a checkout ended in FAILED, as a stable machine-readable code. */
export const ORDER_FAILURE_REASONS = [
  'SLOT_FULL',
  'SLOT_CLOSED',
  'SLOT_CUTOFF_PASSED',
  'SLOT_NOT_FOUND',
  'OUTLET_NOT_FOUND',
  'OUTLET_INACTIVE',
  'ITEM_NOT_FOUND',
  'ITEM_UNAVAILABLE',
  'INSUFFICIENT_STOCK',
  'RESERVATION_EXPIRED',
  'CHECKOUT_TIMEOUT',
  'UNKNOWN',
] as const;
export const orderFailureReasonSchema = z.enum(ORDER_FAILURE_REASONS);
export type OrderFailureReason = z.infer<typeof orderFailureReasonSchema>;

/** The `Idempotency-Key` header: a client-generated UUID, reused across retries of one attempt. */
export const idempotencyKeySchema = z.uuid();

/**
 * Cart bounds (planning.md section 4): up to 20 distinct items, 10 of each. Duplicate item ids in
 * the request are summed server-side before the per-item bound is applied.
 */
export const checkoutRequestSchema = z.strictObject({
  outletId: outletIdSchema,
  slotId: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid slot id'),
  items: z.array(cartItemSchema).min(1).max(20),
  paymentMethod: paymentMethodSchema,
});
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

export const pickupRecommendationRequestSchema = checkoutRequestSchema
  .pick({ outletId: true, items: true })
  .extend({ serviceDate: serviceDateLike });
export type PickupRecommendationRequest = z.infer<typeof pickupRecommendationRequestSchema>;

export const pickupRecommendationSchema = z.object({
  recommendedSlotId: z.string().nullable(),
});

export const orderItemDtoSchema = z.object({
  menuItemId: z.string(),
  name: z.string().nullable(),
  pricePaise: z.number().int().nonnegative().nullable(),
  qty: z.number().int().positive(),
});
export type OrderItemDto = z.infer<typeof orderItemDtoSchema>;

export const orderHistoryEntrySchema = z.object({
  status: orderStatusSchema,
  at: z.string(),
  note: z.string().nullable(),
});

export const orderDtoSchema = z.object({
  id: z.string(),
  status: orderStatusSchema,
  outletId: z.string(),
  slotId: z.string(),
  serviceDate: z.string(),
  slotStartsAt: z.string(),
  slotEndsAt: z.string(),
  items: z.array(orderItemDtoSchema),
  /** Known once the catalog has priced the cart; null while the checkout is still reserving. */
  totalPaise: z.number().int().nonnegative().nullable(),
  tokenNumber: z.number().int().positive().nullable(),
  paymentMethod: paymentMethodSchema,
  paymentStatus: z.string(),
  failureReason: orderFailureReasonSchema.nullable(),
  /** Present only for the owner, and only once the order is PLACED or later. Never in events. */
  pickupCode: z.string().nullable(),
  history: z.array(orderHistoryEntrySchema),
  canCancel: z.boolean(),
  /** Counter payment has been recorded by staff (always false for orders not paid at counter). */
  paymentRecorded: z.boolean(),
  checkInAt: z.string().nullable(),
  readyAt: z.string().nullable(),
  pickedUpAt: z.string().nullable(),
  version: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type OrderDto = z.infer<typeof orderDtoSchema>;

/** Kitchen steps staff drive with `PATCH /orders/:id/status`. Pickup has its own route. */
export const KITCHEN_TARGET_STATUSES = ['ACCEPTED', 'PREPARING', 'READY'] as const;
export const orderStatusChangeRequestSchema = z.strictObject({
  status: z.enum(KITCHEN_TARGET_STATUSES),
  expectedVersion: z.number().int().min(1),
});
export type OrderStatusChangeRequest = z.infer<typeof orderStatusChangeRequestSchema>;

/** Statuses the kitchen board shows. Pending checkouts are never shown to staff. */
export const KITCHEN_VISIBLE_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'] as const;

export const staffOrderQuerySchema = z.strictObject({
  outletId: outletIdSchema,
  serviceDate: serviceDateLike.optional(),
  slotId: z
    .string()
    .regex(/^[0-9a-f]{24}$/i)
    .optional(),
  status: z
    .string()
    .transform((v) => v.split(',').filter(Boolean))
    .pipe(z.array(z.enum(KITCHEN_VISIBLE_STATUSES)).min(1).max(4))
    .optional(),
});

/** Identify the order at the counter: the QR's code, or the token number printed on the screen. */
export const pickupLookupSchema = z
  .strictObject({
    outletId: outletIdSchema,
    serviceDate: serviceDateLike.optional(),
    token: z.number().int().min(1).max(100_000).optional(),
    code: z
      .string()
      .regex(/^[0-9A-Z]{24}$/)
      .optional(),
  })
  .refine((v) => (v.token === undefined) !== (v.code === undefined), 'give a token or a code');
export type PickupLookup = z.infer<typeof pickupLookupSchema>;

export const pickupRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  code: z
    .string()
    .regex(/^[0-9A-Z]{24}$/)
    .optional(),
  token: z.number().int().min(1).max(100_000).optional(),
});
export type PickupRequest = z.infer<typeof pickupRequestSchema>;

export const counterPaymentRequestSchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
});

/** Public screen data: token numbers and coarse status only. No names, items or order ids. */
export const displayBoardSchema = z.object({
  outletId: z.string(),
  serviceDate: z.string(),
  preparing: z.array(z.number().int().positive()),
  ready: z.array(z.number().int().positive()),
});
export type DisplayBoard = z.infer<typeof displayBoardSchema>;

export const orderListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.literal('PICKED_UP').optional(),
});

export const checkoutAcceptedSchema = z.object({
  orderId: z.string(),
  status: orderStatusSchema,
  statusUrl: z.string(),
});
export type CheckoutAccepted = z.infer<typeof checkoutAcceptedSchema>;

/**
 * Sanitized order snapshot carried by lifecycle events. It never holds the pickup code, a payment
 * credential or another user's data beyond the owner's id (planning.md section 6).
 */
export const orderEventSnapshotSchema = z.object({
  orderId: z.string(),
  userId: z.string(),
  outletId: z.string(),
  slotId: z.string(),
  serviceDate: z.string(),
  status: orderStatusSchema,
  tokenNumber: z.number().int().positive().nullable(),
  totalPaise: z.number().int().nonnegative().nullable(),
  items: z.array(orderItemDtoSchema),
  failureReason: orderFailureReasonSchema.nullish(),
  version: z.number().int().nonnegative(),
});
export type OrderEventSnapshot = z.infer<typeof orderEventSnapshotSchema>;
