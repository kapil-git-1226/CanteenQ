import type { ClientSession } from 'mongoose';
import {
  ReservationModel,
  type ReservationItemSnapshot,
  type ReservationState,
  type StockReservationRecord,
} from '../models/reservation.model.js';

export interface NewReservation {
  orderId: string;
  outletId: string;
  serviceDate: string;
  items: ReservationItemSnapshot[];
  totalPaise: number;
  expiresAt: Date;
  requestHash: string;
}

const DUPLICATE_KEY = 11000;
export const isDuplicateKeyError = (err: unknown): boolean =>
  (err as { code?: number } | null)?.code === DUPLICATE_KEY;

export class ReservationRepository {
  findByOrderId(orderId: string, session?: ClientSession): Promise<StockReservationRecord | null> {
    return ReservationModel.findOne({ orderId })
      .session(session ?? null)
      .lean<StockReservationRecord>()
      .exec();
  }

  async insert(data: NewReservation, session: ClientSession): Promise<StockReservationRecord> {
    const doc = await ReservationModel.create(
      [
        {
          orderId: data.orderId,
          outletId: data.outletId,
          serviceDate: data.serviceDate,
          items: data.items,
          totalPaise: data.totalPaise,
          state: 'HELD' as ReservationState,
          tombstone: false,
          requestHash: data.requestHash,
          expiresAt: data.expiresAt,
          version: 1,
        },
      ],
      { session },
    );
    return doc[0]!.toObject();
  }

  /** CAS: only a live, unexpired HELD reservation can be confirmed. */
  markConfirmed(
    orderId: string,
    now: Date,
    session: ClientSession,
  ): Promise<StockReservationRecord | null> {
    return ReservationModel.findOneAndUpdate(
      { orderId, state: 'HELD', expiresAt: { $gt: now } },
      { $set: { state: 'CONFIRMED' as ReservationState }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<StockReservationRecord>()
      .exec();
  }

  /** Returns the pre-update document (its prior state decides which inventory counters move). */
  markReleased(orderId: string, session: ClientSession): Promise<StockReservationRecord | null> {
    return ReservationModel.findOneAndUpdate(
      { orderId, state: { $in: ['HELD', 'CONFIRMED'] } },
      { $set: { state: 'RELEASED' as ReservationState }, $inc: { version: 1 } },
      { returnDocument: 'before', session },
    )
      .lean<StockReservationRecord>()
      .exec();
  }

  /** Marks a HELD reservation EXPIRED; returns the pre-update document, or null if none is due. */
  async expireOneDue(now: Date, session: ClientSession): Promise<StockReservationRecord | null> {
    return ReservationModel.findOneAndUpdate(
      { state: 'HELD', expiresAt: { $lte: now } },
      { $set: { state: 'EXPIRED' as ReservationState }, $inc: { version: 1 } },
      { sort: { expiresAt: 1 }, returnDocument: 'before', session },
    )
      .lean<StockReservationRecord>()
      .exec();
  }

  /**
   * A release arrived before any reserve for this orderId: record a terminal tombstone so a late
   * reserve/confirm can never resurrect it (planning.md section 4). Returns null on a duplicate-key
   * race (another writer inserted first); the caller rereads.
   */
  async insertTombstone(
    orderId: string,
    outletId: string,
    session: ClientSession,
  ): Promise<StockReservationRecord | null> {
    try {
      const doc = await ReservationModel.create(
        [
          {
            orderId,
            outletId,
            serviceDate: null,
            items: [],
            totalPaise: 0,
            state: 'RELEASED' as ReservationState,
            tombstone: true,
            requestHash: null,
            expiresAt: null,
            version: 1,
          },
        ],
        { session },
      );
      return doc[0]!.toObject();
    } catch (err) {
      if (isDuplicateKeyError(err)) return null;
      throw err;
    }
  }
}
