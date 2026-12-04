import { randomUUID } from 'node:crypto';
import { EXCHANGES, type Message, type ORDER_EVENT_TYPES } from '@canteenq/contracts';
import { enqueueOutbox, type OutboxRecord } from '@canteenq/messaging';
import type { Collection } from 'mongodb';
import type { ClientSession } from 'mongoose';
import type { SagaCommand } from '../domain/saga.js';
import type { OrderRecord } from '../models/order.model.js';
import type { SagaRecord } from '../models/saga.model.js';

const PRODUCER = 'order-service';

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/**
 * The sanitized, versioned picture of an order that leaves this service: in every lifecycle event
 * and in the paginated snapshots the analytics rebuild reads. No pickup code, no credentials, no
 * name. Keeping one builder means a rebuild and the live events can never disagree on shape.
 */
export function orderSnapshot(order: OrderRecord) {
  return {
    orderId: order._id.toString(),
    userId: order.userId,
    outletId: order.outletId,
    slotId: order.slotId,
    serviceDate: order.serviceDate,
    status: order.status,
    tokenNumber: order.tokenNumber,
    totalPaise: order.totalPaise,
    items: order.items,
    failureReason: order.failureReason,
    version: order.version,
    slotStartsAt: iso(order.slotStartsAt),
    slotEndsAt: iso(order.slotEndsAt),
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    createdAt: iso(order.createdAt),
    checkInAt: iso(order.checkInAt),
    history: (order.history ?? []).map((h) => ({ status: h.status, at: h.at.toISOString() })),
  };
}

/**
 * Everything the order service sends leaves through the outbox, in the same transaction as the
 * state change that caused it. So a command exists if and only if the saga step that sends it was
 * recorded, and a crash between "decided" and "sent" cannot lose it.
 */
export class OrderEventsService {
  constructor(private readonly outbox: Collection<OutboxRecord>) {}

  private envelope(
    kind: 'command' | 'event',
    type: Message['type'],
    order: OrderRecord,
    payload: unknown,
    causationId?: string,
  ): Message {
    const orderId = order._id.toString();
    return {
      messageId: randomUUID(),
      kind,
      type,
      version: 1,
      occurredAt: new Date().toISOString(),
      producer: PRODUCER,
      correlationId: orderId,
      ...(causationId ? { causationId } : {}),
      aggregateId: orderId,
      aggregateVersion: order.version,
      payload,
    } as Message;
  }

  /**
   * Send one saga command. The payload is built from the order and the saga's deadline, and the
   * `operationId` is stable per step, so a re-send is recognisably the same operation. The
   * receiving services are idempotent per order, so a duplicate command is harmless.
   */
  command(
    type: SagaCommand,
    order: OrderRecord,
    saga: Pick<SagaRecord, 'deadline'>,
    session: ClientSession,
  ): Promise<void> {
    const orderId = order._id.toString();
    const expiresAt = saga.deadline.toISOString();
    const payloads: Record<SagaCommand, unknown> = {
      'slot.reserve': {
        orderId,
        outletId: order.outletId,
        slotId: order.slotId,
        expiresAt,
        operationId: `${orderId}:slot-reserve`,
      },
      'inventory.reserve': {
        orderId,
        outletId: order.outletId,
        serviceDate: order.serviceDate,
        items: order.items.map((i) => ({ menuItemId: i.menuItemId, qty: i.qty })),
        expiresAt,
        operationId: `${orderId}:inventory-reserve`,
      },
      'slot.confirm': { orderId, operationId: `${orderId}:slot-confirm` },
      'inventory.confirm': { orderId, operationId: `${orderId}:inventory-confirm` },
      'slot.release': { orderId, operationId: `${orderId}:slot-release` },
      'inventory.release': { orderId, operationId: `${orderId}:inventory-release` },
      // The amount is the catalog's price snapshot on the order, never anything the client sent.
      'payment.initiate': {
        orderId,
        userId: order.userId,
        outletId: order.outletId,
        amountPaise: order.totalPaise ?? 0,
        currency: 'INR',
        expiresAt,
        operationId: `${orderId}:payment-initiate`,
      },
      'payment.refund': {
        orderId,
        reason: order.status,
        operationId: `${orderId}:payment-refund`,
      },
    };
    return enqueueOutbox(
      this.outbox,
      this.envelope('command', type, order, payloads[type]),
      { exchange: EXCHANGES.commands, routingKey: type },
      session,
    );
  }

  /** A lifecycle event with a sanitized snapshot: no pickup code, no credentials. */
  orderEvent(
    type: (typeof ORDER_EVENT_TYPES)[number],
    order: OrderRecord,
    session: ClientSession,
  ): Promise<void> {
    return enqueueOutbox(
      this.outbox,
      this.envelope('event', type, order, orderSnapshot(order)),
      { exchange: EXCHANGES.events, routingKey: type },
      session,
    );
  }
}
