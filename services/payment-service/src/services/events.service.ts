import { randomUUID } from 'node:crypto';
import { EXCHANGES, type Message } from '@canteenq/contracts';
import { enqueueOutbox, type OutboxRecord } from '@canteenq/messaging';
import type { Collection } from 'mongodb';
import type { ClientSession } from 'mongoose';
import type { AttemptRecord } from '../models/attempt.model.js';
import type { RefundRecord } from '../models/refund.model.js';

const PRODUCER = 'payment-service';

/**
 * Everything the payment service says leaves through the outbox, in the same transaction as the
 * state change behind it. So an event exists if and only if the change was committed.
 */
export class PaymentEventsService {
  constructor(private readonly outbox: Collection<OutboxRecord>) {}

  private send(
    type: Message['type'],
    orderId: string,
    version: number,
    payload: unknown,
    session: ClientSession,
  ): Promise<void> {
    const message = {
      messageId: randomUUID(),
      kind: 'event',
      type,
      version: 1,
      occurredAt: new Date().toISOString(),
      producer: PRODUCER,
      correlationId: orderId,
      aggregateId: orderId,
      aggregateVersion: version,
      payload,
    } as Message;
    return enqueueOutbox(
      this.outbox,
      message,
      { exchange: EXCHANGES.events, routingKey: type },
      session,
    );
  }

  private base(a: AttemptRecord) {
    return {
      orderId: a.orderId,
      attemptId: a._id.toString(),
      attemptNo: a.attemptNo,
    };
  }

  initiated(a: AttemptRecord, session: ClientSession): Promise<void> {
    return this.send(
      'payment.initiated',
      a.orderId,
      a.version,
      { ...this.base(a), amountPaise: a.amountPaise, state: 'CREATED' },
      session,
    );
  }

  captured(a: AttemptRecord, session: ClientSession): Promise<void> {
    return this.send(
      'payment.captured',
      a.orderId,
      a.version,
      { ...this.base(a), amountPaise: a.amountPaise, state: 'CAPTURED', outletId: a.outletId },
      session,
    );
  }

  failed(a: AttemptRecord, reasonCode: string, message: string, session: ClientSession) {
    return this.send(
      'payment.failed',
      a.orderId,
      a.version,
      { ...this.base(a), reasonCode, message: message.slice(0, 300) },
      session,
    );
  }

  unknown(a: AttemptRecord, message: string, session: ClientSession): Promise<void> {
    return this.send(
      'payment.unknown',
      a.orderId,
      a.version,
      { ...this.base(a), message: message.slice(0, 300) },
      session,
    );
  }

  refunded(r: RefundRecord, session: ClientSession): Promise<void> {
    return this.send(
      'payment.refunded',
      r.orderId,
      1,
      {
        orderId: r.orderId,
        refundId: r._id.toString(),
        amountPaise: r.amountPaise,
        state: 'REFUNDED',
      },
      session,
    );
  }

  refundFailed(
    r: RefundRecord,
    reasonCode: string,
    message: string,
    session: ClientSession,
  ): Promise<void> {
    return this.send(
      'payment.refund_failed',
      r.orderId,
      1,
      {
        orderId: r.orderId,
        refundId: r._id.toString(),
        reasonCode,
        message: message.slice(0, 300),
      },
      session,
    );
  }
}
