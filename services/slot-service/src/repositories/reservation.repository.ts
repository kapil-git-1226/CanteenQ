import type { ClientSession } from 'mongoose';
import {
  SlotReservationModel,
  type SlotReservationRecord,
  type SlotReservationState,
} from '../models/slot-reservation.model.js';

export interface NewHeldReservation {
  orderId: string;
  slotId: string;
  outletId: string;
  serviceDate: string;
  startsAt: Date;
  endsAt: Date;
  cutoffAt: Date;
  requestHash: string;
  expiresAt: Date;
}

export class SlotReservationRepository {
  findByOrderId(orderId: string, session?: ClientSession): Promise<SlotReservationRecord | null> {
    return SlotReservationModel.findOne({ orderId })
      .session(session ?? null)
      .lean<SlotReservationRecord>()
      .exec();
  }

  async insertHeld(
    data: NewHeldReservation,
    session: ClientSession,
  ): Promise<SlotReservationRecord> {
    const docs = await SlotReservationModel.create(
      [{ ...data, state: 'HELD' as SlotReservationState, tombstone: false, version: 1 }],
      { session },
    );
    return docs[0]!.toObject();
  }

  /** CAS: only a live, unexpired HELD reservation can be confirmed. Returns the updated row. */
  markConfirmed(
    orderId: string,
    now: Date,
    session: ClientSession,
  ): Promise<SlotReservationRecord | null> {
    return SlotReservationModel.findOneAndUpdate(
      { orderId, state: 'HELD', expiresAt: { $gt: now } },
      { $set: { state: 'CONFIRMED' as SlotReservationState }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<SlotReservationRecord>()
      .exec();
  }

  /** Returns the row as it was before the update; its prior state decides which counter moves. */
  markReleased(orderId: string, session: ClientSession): Promise<SlotReservationRecord | null> {
    return SlotReservationModel.findOneAndUpdate(
      { orderId, state: { $in: ['HELD', 'CONFIRMED'] } },
      { $set: { state: 'RELEASED' as SlotReservationState }, $inc: { version: 1 } },
      { returnDocument: 'before', session },
    )
      .lean<SlotReservationRecord>()
      .exec();
  }

  /** Flips the oldest due HELD reservation to EXPIRED; returns the row as it was before. */
  expireOneDue(now: Date, session: ClientSession): Promise<SlotReservationRecord | null> {
    return SlotReservationModel.findOneAndUpdate(
      { state: 'HELD', expiresAt: { $lte: now } },
      { $set: { state: 'EXPIRED' as SlotReservationState }, $inc: { version: 1 } },
      { sort: { expiresAt: 1 }, returnDocument: 'before', session },
    )
      .lean<SlotReservationRecord>()
      .exec();
  }

  /**
   * A release arrived before any reserve: record a terminal tombstone so a late reserve or
   * confirm cannot resurrect the order. A duplicate-key error is deliberately not caught: it
   * aborts the surrounding transaction, and the redelivered command then sees the existing row.
   */
  async insertTombstone(
    orderId: string,
    outletId: string,
    slotId: string,
    session: ClientSession,
  ): Promise<SlotReservationRecord> {
    const docs = await SlotReservationModel.create(
      [
        {
          orderId,
          outletId,
          slotId,
          state: 'RELEASED' as SlotReservationState,
          tombstone: true,
          version: 1,
        },
      ],
      { session },
    );
    return docs[0]!.toObject();
  }
}
