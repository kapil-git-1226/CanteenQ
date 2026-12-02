import { randomUUID } from 'node:crypto';
import { EXCHANGES, type Message, type SlotReasonCode } from '@canteenq/contracts';
import { enqueueOutbox, type OutboxRecord } from '@canteenq/messaging';
import type { ClientSession } from 'mongoose';
import type { Collection } from 'mongodb';
import type { SlotReservationRecord } from '../models/slot-reservation.model.js';
import type { SlotRecord } from '../models/slot.model.js';

const PRODUCER = 'slot-service';

/** Correlation carried from the command that caused an event, so a saga can match its replies. */
export interface EventContext {
  correlationId?: string | undefined;
  causationId?: string | undefined;
}

/**
 * Reply and lifecycle events. Every method takes the caller's transaction session, so the event
 * row commits atomically with the counters and reservation it describes (transactional outbox).
 */
export class SlotEventsService {
  constructor(private readonly outbox: Collection<OutboxRecord>) {}

  private envelope(
    type: Message['type'],
    aggregateId: string,
    aggregateVersion: number,
    payload: unknown,
    fallbackCorrelation: string,
    ctx: EventContext,
  ): Message {
    return {
      messageId: randomUUID(),
      kind: 'event',
      type,
      version: 1,
      occurredAt: new Date().toISOString(),
      producer: PRODUCER,
      correlationId: ctx.correlationId ?? fallbackCorrelation,
      ...(ctx.causationId ? { causationId: ctx.causationId } : {}),
      aggregateId,
      aggregateVersion,
      payload,
    } as Message;
  }

  private publish(message: Message, session: ClientSession): Promise<void> {
    return enqueueOutbox(
      this.outbox,
      message,
      { exchange: EXCHANGES.events, routingKey: message.type },
      session,
    );
  }

  reserved(r: SlotReservationRecord, session: ClientSession, ctx: EventContext = {}) {
    return this.publish(
      this.envelope(
        'slot.reserved',
        r.orderId,
        r.version,
        {
          orderId: r.orderId,
          reservationId: r._id.toString(),
          slotId: r.slotId,
          outletId: r.outletId,
          serviceDate: r.serviceDate,
          startsAt: r.startsAt?.toISOString(),
          endsAt: r.endsAt?.toISOString(),
          state: 'HELD',
          expiresAt: r.expiresAt?.toISOString(),
        },
        r.orderId,
        ctx,
      ),
      session,
    );
  }

  confirmed(r: SlotReservationRecord, session: ClientSession, ctx: EventContext = {}) {
    return this.publish(
      this.envelope(
        'slot.confirmed',
        r.orderId,
        r.version,
        {
          orderId: r.orderId,
          reservationId: r._id.toString(),
          slotId: r.slotId,
          state: 'CONFIRMED',
        },
        r.orderId,
        ctx,
      ),
      session,
    );
  }

  released(
    orderId: string,
    r: SlotReservationRecord | null,
    session: ClientSession,
    ctx: EventContext = {},
  ) {
    return this.publish(
      this.envelope(
        'slot.released',
        orderId,
        r?.version ?? 1,
        {
          orderId,
          reservationId: r?._id.toString(),
          slotId: r?.slotId || undefined,
          state: 'RELEASED',
        },
        orderId,
        ctx,
      ),
      session,
    );
  }

  reservationFailed(
    fields: {
      orderId: string;
      slotId?: string | undefined;
      outletId?: string | undefined;
      reasonCode: SlotReasonCode;
      message: string;
    },
    session: ClientSession,
    ctx: EventContext = {},
  ) {
    return this.publish(
      this.envelope(
        'slot.reservation_failed',
        fields.orderId,
        0,
        {
          orderId: fields.orderId,
          slotId: fields.slotId,
          outletId: fields.outletId,
          reasonCode: fields.reasonCode,
          message: fields.message,
        },
        fields.orderId,
        ctx,
      ),
      session,
    );
  }

  expired(r: SlotReservationRecord, session: ClientSession) {
    return this.publish(
      this.envelope(
        'slot.expired',
        r.orderId,
        r.version,
        { orderId: r.orderId, reservationId: r._id.toString(), slotId: r.slotId },
        r.orderId,
        {},
      ),
      session,
    );
  }

  slotUpdated(slot: SlotRecord, session: ClientSession, ctx: EventContext = {}) {
    const id = slot._id.toString();
    return this.publish(
      this.envelope(
        'slot.updated',
        id,
        slot.version,
        {
          slotId: id,
          outletId: slot.outletId,
          serviceDate: slot.serviceDate,
          capacity: slot.capacity,
          held: slot.held,
          booked: slot.booked,
          status: slot.status,
          version: slot.version,
        },
        id,
        ctx,
      ),
      session,
    );
  }
}
