import { z } from 'zod';

/** Exchanges, planning.md section 6. Retry/DLX exchanges implement the retry + DLQ topology. */
export const EXCHANGES = {
  events: 'canteenq.events.v1',
  commands: 'canteenq.commands.v1',
  retry: 'canteenq.retry.v1',
  dlx: 'canteenq.dlx.v1',
} as const;

/** Durable per-service queues named in planning.md section 6. */
export const QUEUES = {
  slotCommands: 'slot.commands.v1',
  catalogCommands: 'catalog.commands.v1',
  paymentCommands: 'payment.commands.v1',
  orderEvents: 'order.events.v1',
  authEvents: 'auth.events.v1',
  notificationEvents: 'notification.events.v1',
  analyticsEvents: 'analytics.events.v1',
  slotEvents: 'slot.events.v1',
} as const;

/** Bounded retry delays: 1s, 5s, 30s, 2min, 10min. */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000, 600_000] as const;

/** Command routing keys on the direct commands exchange, bound to the owning service's queue. */
export const COMMAND_ROUTING_KEYS = {
  inventoryReserve: 'inventory.reserve',
  inventoryConfirm: 'inventory.confirm',
  inventoryRelease: 'inventory.release',
  slotReserve: 'slot.reserve',
  slotConfirm: 'slot.confirm',
  slotRelease: 'slot.release',
  paymentInitiate: 'payment.initiate',
  paymentRefund: 'payment.refund',
} as const;

/** Queues each service declares at startup. Gateway has none. Domain bindings arrive per phase. */
export const SERVICE_QUEUES: Readonly<Record<string, readonly string[]>> = {
  auth: [QUEUES.authEvents],
  catalog: [QUEUES.catalogCommands],
  slot: [QUEUES.slotCommands, QUEUES.slotEvents],
  order: [QUEUES.orderEvents],
  payment: [QUEUES.paymentCommands],
  notification: [QUEUES.notificationEvents],
  analytics: [QUEUES.analyticsEvents],
};

export const MESSAGE_KINDS = ['command', 'event'] as const;

const isoInstant = z.string().datetime({ offset: false });

/** Fields shared by every message (planning.md section 6 envelope). */
export const envelopeBaseShape = {
  messageId: z.string().uuid(),
  version: z.number().int().positive(),
  occurredAt: isoInstant,
  producer: z.string().min(1),
  correlationId: z.string().min(1),
  // `nullish` (not just `optional`): MongoDB's driver round-trips a JS `undefined` field value as
  // BSON `null` when a message passes through the outbox collection, so a consumer re-parsing a
  // persisted-then-relayed message must accept `null` here too, not only a missing key.
  causationId: z.string().min(1).nullish(),
  aggregateId: z.string().min(1),
  aggregateVersion: z.number().int().nonnegative(),
} as const;

/** `system.smoke` exists only to prove the pipeline; domain messages arrive in later phases. */
export const smokeEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('system.smoke'),
  payload: z.object({ note: z.string().max(200) }),
});

/**
 * Reasons a catalog command was rejected as a business decision (not a message-processing
 * failure): the command is still acked, a reply event carries the reason (planning.md section 6).
 */
export const CATALOG_REASON_CODES = [
  'OUTLET_NOT_FOUND',
  'OUTLET_INACTIVE',
  'ITEM_NOT_FOUND',
  'ITEM_UNAVAILABLE',
  'INSUFFICIENT_STOCK',
  'ALREADY_RELEASED',
  'RESERVATION_EXPIRED',
  'RESERVATION_NOT_FOUND',
  'DUPLICATE_PAYLOAD_MISMATCH',
] as const;
export const catalogReasonCodeSchema = z.enum(CATALOG_REASON_CODES);
export type CatalogReasonCode = z.infer<typeof catalogReasonCodeSchema>;

/** One line item of a reserve command. Cart bounds mirror planning.md section 4. */
export const cartItemSchema = z.object({
  menuItemId: z.string().min(1).max(64),
  qty: z.number().int().min(1).max(10),
});
export type CartItem = z.infer<typeof cartItemSchema>;

const inventoryItemSnapshotSchema = z.object({
  menuItemId: z.string(),
  name: z.string(),
  pricePaise: z.number().int().nonnegative(),
  qty: z.number().int().positive(),
});

/** Order -> catalog: reserve every item of a cart atomically (planning.md section 5). */
export const inventoryReserveCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('inventory.reserve'),
  payload: z.object({
    orderId: z.string().min(1),
    outletId: z.string().min(1),
    serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    items: z.array(cartItemSchema).min(1).max(20),
    expiresAt: isoInstant,
    requestHash: z.string().optional(),
    operationId: z.string().optional(),
  }),
});

export const inventoryConfirmCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('inventory.confirm'),
  payload: z.object({ orderId: z.string().min(1), operationId: z.string().optional() }),
});

export const inventoryReleaseCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('inventory.release'),
  payload: z.object({ orderId: z.string().min(1), operationId: z.string().optional() }),
});

export const inventoryReservedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('inventory.reserved'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string(),
    outletId: z.string(),
    serviceDate: z.string(),
    items: z.array(inventoryItemSnapshotSchema),
    totalPaise: z.number().int().nonnegative(),
    state: z.literal('HELD'),
    expiresAt: isoInstant,
  }),
});

export const inventoryConfirmedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('inventory.confirmed'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string(),
    state: z.literal('CONFIRMED'),
  }),
});

export const inventoryReleasedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('inventory.released'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string().nullish(),
    state: z.literal('RELEASED'),
  }),
});

export const inventoryReservationFailedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('inventory.reservation_failed'),
  payload: z.object({
    orderId: z.string(),
    outletId: z.string().nullish(),
    reasonCode: catalogReasonCodeSchema,
    message: z.string(),
  }),
});

export const inventoryExpiredEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('inventory.expired'),
  payload: z.object({ orderId: z.string(), reservationId: z.string() }),
});

/** Catalog outlet lifecycle, consumed by the slot service from Phase 3 onward. */
export const outletUpdatedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('outlet.updated'),
  payload: z.object({
    outletId: z.string(),
    active: z.boolean(),
    configVersion: z.number().int().nonnegative(),
  }),
});

export const menuAvailabilityChangedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('menu.availability_changed'),
  payload: z.object({
    outletId: z.string(),
    menuItemId: z.string(),
    isAvailable: z.boolean(),
    version: z.number().int().nonnegative(),
  }),
});

/** Reasons a slot command was rejected as a business decision (acked, with a reply event). */
export const SLOT_REASON_CODES = [
  'OUTLET_NOT_FOUND',
  'OUTLET_INACTIVE',
  'SLOT_NOT_FOUND',
  'SLOT_CLOSED',
  'SLOT_FULL',
  'SLOT_CUTOFF_PASSED',
  'ALREADY_RELEASED',
  'RESERVATION_EXPIRED',
  'RESERVATION_NOT_FOUND',
  'DUPLICATE_PAYLOAD_MISMATCH',
] as const;
export const slotReasonCodeSchema = z.enum(SLOT_REASON_CODES);
export type SlotReasonCode = z.infer<typeof slotReasonCodeSchema>;

/** Order -> slot: hold one place in a slot until `expiresAt` (planning.md section 5). */
export const slotReserveCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('slot.reserve'),
  payload: z.object({
    orderId: z.string().min(1),
    outletId: z.string().min(1),
    slotId: z.string().min(1).max(64),
    expiresAt: isoInstant,
    operationId: z.string().optional(),
  }),
});

export const slotConfirmCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('slot.confirm'),
  payload: z.object({ orderId: z.string().min(1), operationId: z.string().optional() }),
});

export const slotReleaseCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('slot.release'),
  payload: z.object({ orderId: z.string().min(1), operationId: z.string().optional() }),
});

export const slotReservedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.reserved'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string(),
    slotId: z.string(),
    outletId: z.string(),
    serviceDate: z.string(),
    startsAt: isoInstant,
    endsAt: isoInstant,
    state: z.literal('HELD'),
    expiresAt: isoInstant,
    operationId: z.string().nullish(),
  }),
});

export const slotConfirmedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.confirmed'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string(),
    slotId: z.string(),
    state: z.literal('CONFIRMED'),
  }),
});

export const slotReleasedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.released'),
  payload: z.object({
    orderId: z.string(),
    reservationId: z.string().nullish(),
    slotId: z.string().nullish(),
    state: z.literal('RELEASED'),
  }),
});

export const slotReservationFailedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.reservation_failed'),
  payload: z.object({
    orderId: z.string(),
    slotId: z.string().nullish(),
    outletId: z.string().nullish(),
    reasonCode: slotReasonCodeSchema,
    message: z.string(),
  }),
});

export const slotExpiredEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.expired'),
  payload: z.object({ orderId: z.string(), reservationId: z.string(), slotId: z.string() }),
});

/** Any change to a slot's counters, capacity or status; an invalidation with the new numbers. */
export const slotUpdatedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('slot.updated'),
  payload: z.object({
    slotId: z.string(),
    outletId: z.string(),
    serviceDate: z.string(),
    capacity: z.number().int().nonnegative(),
    held: z.number().int().nonnegative(),
    booked: z.number().int().nonnegative(),
    status: z.enum(['open', 'closed']),
    version: z.number().int().nonnegative(),
  }),
});

const orderSnapshotPayload = z.object({
  orderId: z.string(),
  userId: z.string(),
  outletId: z.string(),
  slotId: z.string(),
  serviceDate: z.string(),
  status: z.string(),
  tokenNumber: z.number().int().positive().nullable(),
  totalPaise: z.number().int().nonnegative().nullable(),
  items: z.array(
    z.object({
      menuItemId: z.string(),
      name: z.string().nullable(),
      pricePaise: z.number().int().nonnegative().nullable(),
      qty: z.number().int().positive(),
    }),
  ),
  failureReason: z.string().nullish(),
  version: z.number().int().nonnegative(),
  // Additive optional fields (still v1): what the analytics projection needs, with no PII.
  slotStartsAt: isoInstant.nullish(),
  slotEndsAt: isoInstant.nullish(),
  paymentMethod: z.enum(['PAY_AT_COUNTER', 'ONLINE']).nullish(),
  paymentStatus: z.string().nullish(),
  createdAt: isoInstant.nullish(),
  checkInAt: isoInstant.nullish(),
  /** Status changes with their instants; the first entry per status is when it was first reached. */
  history: z.array(z.object({ status: z.string(), at: isoInstant })).nullish(),
});
export const orderSnapshotSchema = orderSnapshotPayload;
export type OrderSnapshot = z.infer<typeof orderSnapshotPayload>;

/** Order lifecycle events. Sanitized snapshots only: no pickup code, no credentials. */
export const orderConfirmedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('order.confirmed'),
  payload: orderSnapshotPayload,
});

export const orderFailedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('order.failed'),
  payload: orderSnapshotPayload,
});

export const orderCancelledEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('order.cancelled'),
  payload: orderSnapshotPayload,
});

/** Kitchen and pickup lifecycle events (Phase 6), same sanitized snapshot as the others. */
const orderLifecycleEvent = <T extends string>(type: T) =>
  z.object({
    ...envelopeBaseShape,
    kind: z.literal('event'),
    type: z.literal(type),
    payload: orderSnapshotPayload,
  });
export const orderAcceptedEventSchema = orderLifecycleEvent('order.accepted');
export const orderPreparingEventSchema = orderLifecycleEvent('order.preparing');
export const orderReadyEventSchema = orderLifecycleEvent('order.ready');
export const orderPickedUpEventSchema = orderLifecycleEvent('order.picked_up');
export const orderNoShowEventSchema = orderLifecycleEvent('order.no_show');

/** Every order event type a consumer (notification, analytics, auth) can be bound to. */
export const ORDER_EVENT_TYPES = [
  'order.confirmed',
  'order.failed',
  'order.cancelled',
  'order.accepted',
  'order.preparing',
  'order.ready',
  'order.picked_up',
  'order.no_show',
] as const;

/** Order -> payment: start an online payment for a priced order (planning.md section 5). */
export const paymentInitiateCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('payment.initiate'),
  payload: z.object({
    orderId: z.string().min(1),
    userId: z.string().min(1),
    outletId: z.string().min(1),
    /** From the order's authoritative price snapshot, never from the client. */
    amountPaise: z.number().int().min(1),
    currency: z.literal('INR'),
    expiresAt: isoInstant,
    operationId: z.string().optional(),
  }),
});

/** Order -> payment: give back whatever this order's customer paid. Idempotent per order. */
export const paymentRefundCommandSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('command'),
  type: z.literal('payment.refund'),
  payload: z.object({
    orderId: z.string().min(1),
    reason: z.string().max(100),
    operationId: z.string().optional(),
  }),
});

export const paymentInitiatedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.initiated'),
  payload: z.object({
    orderId: z.string(),
    attemptId: z.string(),
    attemptNo: z.number().int().positive(),
    amountPaise: z.number().int().positive(),
    state: z.literal('CREATED'),
  }),
});

export const paymentCapturedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.captured'),
  payload: z.object({
    orderId: z.string(),
    attemptId: z.string(),
    attemptNo: z.number().int().positive(),
    amountPaise: z.number().int().positive(),
    state: z.literal('CAPTURED'),
    /** Additive: lets analytics attribute revenue to an outlet without calling the owner. */
    outletId: z.string().nullish(),
  }),
});

export const paymentFailedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.failed'),
  payload: z.object({
    orderId: z.string(),
    attemptId: z.string(),
    attemptNo: z.number().int().positive(),
    reasonCode: z.string(),
    message: z.string().max(300),
  }),
});

/** The provider's answer could not be established; a person or the reconciler must settle it. */
export const paymentUnknownEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.unknown'),
  payload: z.object({
    orderId: z.string(),
    attemptId: z.string(),
    attemptNo: z.number().int().positive(),
    message: z.string().max(300),
  }),
});

export const paymentRefundedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.refunded'),
  payload: z.object({
    orderId: z.string(),
    refundId: z.string(),
    amountPaise: z.number().int().positive(),
    state: z.literal('REFUNDED'),
  }),
});

export const paymentRefundFailedEventSchema = z.object({
  ...envelopeBaseShape,
  kind: z.literal('event'),
  type: z.literal('payment.refund_failed'),
  payload: z.object({
    orderId: z.string(),
    refundId: z.string(),
    reasonCode: z.string(),
    message: z.string().max(300),
  }),
});

/** Everything the analytics projection is bound to on `analytics.events.v1`. */
export const ANALYTICS_EVENT_KEYS = [
  ...ORDER_EVENT_TYPES,
  'slot.updated',
  'payment.captured',
  'payment.refunded',
] as const;

/** Payment events the order service reacts to. Bound to `order.events.v1` by routing key. */
export const PAYMENT_EVENT_TYPES = [
  'payment.initiated',
  'payment.captured',
  'payment.failed',
  'payment.unknown',
  'payment.refunded',
  'payment.refund_failed',
] as const;

/**
 * Discriminated union over `type`. Each phase adds members; additive optional fields stay in v1,
 * breaking changes get a new `version` with parallel consumers.
 */
export const messageSchema = z.discriminatedUnion('type', [
  smokeEventSchema,
  inventoryReserveCommandSchema,
  inventoryConfirmCommandSchema,
  inventoryReleaseCommandSchema,
  inventoryReservedEventSchema,
  inventoryConfirmedEventSchema,
  inventoryReleasedEventSchema,
  inventoryReservationFailedEventSchema,
  inventoryExpiredEventSchema,
  outletUpdatedEventSchema,
  menuAvailabilityChangedEventSchema,
  slotReserveCommandSchema,
  slotConfirmCommandSchema,
  slotReleaseCommandSchema,
  slotReservedEventSchema,
  slotConfirmedEventSchema,
  slotReleasedEventSchema,
  slotReservationFailedEventSchema,
  slotExpiredEventSchema,
  slotUpdatedEventSchema,
  orderConfirmedEventSchema,
  orderFailedEventSchema,
  orderCancelledEventSchema,
  orderAcceptedEventSchema,
  orderPreparingEventSchema,
  orderReadyEventSchema,
  orderPickedUpEventSchema,
  orderNoShowEventSchema,
  paymentInitiateCommandSchema,
  paymentRefundCommandSchema,
  paymentInitiatedEventSchema,
  paymentCapturedEventSchema,
  paymentFailedEventSchema,
  paymentUnknownEventSchema,
  paymentRefundedEventSchema,
  paymentRefundFailedEventSchema,
]);

export type Message = z.infer<typeof messageSchema>;
export type MessageType = Message['type'];

export function parseMessage(input: unknown): Message {
  return messageSchema.parse(input);
}
