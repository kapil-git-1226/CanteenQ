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
  causationId: z.string().min(1).optional(),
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
 * Discriminated union over `type`. Each phase adds members; additive optional fields stay in v1,
 * breaking changes get a new `version` with parallel consumers.
 */
export const messageSchema = z.discriminatedUnion('type', [smokeEventSchema]);

export type Message = z.infer<typeof messageSchema>;
export type MessageType = Message['type'];

export function parseMessage(input: unknown): Message {
  return messageSchema.parse(input);
}
