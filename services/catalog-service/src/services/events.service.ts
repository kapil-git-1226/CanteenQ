import { randomUUID } from 'node:crypto';
import type { CatalogReasonCode, Message } from '@canteenq/contracts';
import { EXCHANGES } from '@canteenq/contracts';
import { enqueueOutbox, type OutboxRecord } from '@canteenq/messaging';
import type { ClientSession } from 'mongoose';
import type { Collection } from 'mongodb';
import type { StockReservationRecord } from '../models/reservation.model.js';

const PRODUCER = 'catalog-service';

/** Reply/lifecycle events for the inventory saga and the outlet/menu lifecycle (planning.md 6). */
export class CatalogEventsService {
  constructor(private readonly outbox: Collection<OutboxRecord>) {}

  private envelope(
    type: Message['type'],
    aggregateId: string,
    aggregateVersion: number,
    payload: unknown,
    correlationId: string | undefined,
    causationId: string | undefined,
  ): Message {
    return {
      messageId: randomUUID(),
      kind: 'event',
      type,
      version: 1,
      occurredAt: new Date().toISOString(),
      producer: PRODUCER,
      correlationId: correlationId ?? aggregateId,
      ...(causationId ? { causationId } : {}),
      aggregateId,
      aggregateVersion,
      payload,
    } as Message;
  }

  private async publish(
    message: Message,
    routingKey: string,
    session?: ClientSession,
  ): Promise<void> {
    await enqueueOutbox(this.outbox, message, { exchange: EXCHANGES.events, routingKey }, session);
  }

  async reserved(
    reservation: StockReservationRecord,
    session: ClientSession,
    correlationId?: string,
    causationId?: string,
  ): Promise<void> {
    await this.publish(
      this.envelope(
        'inventory.reserved',
        reservation.orderId,
        reservation.version,
        {
          orderId: reservation.orderId,
          reservationId: reservation._id.toString(),
          outletId: reservation.outletId,
          serviceDate: reservation.serviceDate,
          items: reservation.items,
          totalPaise: reservation.totalPaise,
          state: 'HELD',
          expiresAt: reservation.expiresAt?.toISOString(),
        },
        correlationId,
        causationId,
      ),
      'inventory.reserved',
      session,
    );
  }

  async confirmed(
    reservation: StockReservationRecord,
    session: ClientSession,
    correlationId?: string,
    causationId?: string,
  ): Promise<void> {
    await this.publish(
      this.envelope(
        'inventory.confirmed',
        reservation.orderId,
        reservation.version,
        {
          orderId: reservation.orderId,
          reservationId: reservation._id.toString(),
          state: 'CONFIRMED',
        },
        correlationId,
        causationId,
      ),
      'inventory.confirmed',
      session,
    );
  }

  async released(
    orderId: string,
    reservationId: string | undefined,
    aggregateVersion: number,
    session: ClientSession,
    correlationId?: string,
    causationId?: string,
  ): Promise<void> {
    await this.publish(
      this.envelope(
        'inventory.released',
        orderId,
        aggregateVersion,
        { orderId, reservationId, state: 'RELEASED' },
        correlationId,
        causationId,
      ),
      'inventory.released',
      session,
    );
  }

  async reservationFailed(
    orderId: string,
    outletId: string | undefined,
    reasonCode: CatalogReasonCode,
    message: string,
    session: ClientSession,
    correlationId?: string,
    causationId?: string,
  ): Promise<void> {
    await this.publish(
      this.envelope(
        'inventory.reservation_failed',
        orderId,
        0,
        { orderId, outletId, reasonCode, message },
        correlationId,
        causationId,
      ),
      'inventory.reservation_failed',
      session,
    );
  }

  async expired(reservation: StockReservationRecord, session: ClientSession): Promise<void> {
    await this.publish(
      this.envelope(
        'inventory.expired',
        reservation.orderId,
        reservation.version,
        { orderId: reservation.orderId, reservationId: reservation._id.toString() },
        reservation.orderId,
        undefined,
      ),
      'inventory.expired',
      session,
    );
  }

  async outletUpdated(outletId: string, active: boolean, configVersion: number): Promise<void> {
    await this.publish(
      this.envelope(
        'outlet.updated',
        outletId,
        configVersion,
        { outletId, active, configVersion },
        outletId,
        undefined,
      ),
      'outlet.updated',
    );
  }

  async menuAvailabilityChanged(
    outletId: string,
    menuItemId: string,
    isAvailable: boolean,
    version: number,
  ): Promise<void> {
    await this.publish(
      this.envelope(
        'menu.availability_changed',
        menuItemId,
        version,
        { outletId, menuItemId, isAvailable, version },
        menuItemId,
        undefined,
      ),
      'menu.availability_changed',
    );
  }
}
