import type { SlotReasonCode } from '@canteenq/contracts';
import { runInTransaction } from '@canteenq/http-common';
import type { ClientSession } from 'mongoose';
import { reserveRequestHash } from '../domain/slot-grid.js';
import type { SlotReservationRecord } from '../models/slot-reservation.model.js';
import { isDuplicateKeyError } from '../repositories/mongo-errors.js';
import type { SlotReservationRepository } from '../repositories/reservation.repository.js';
import type { SlotConfigRepository } from '../repositories/slot-config.repository.js';
import type { SlotRepository } from '../repositories/slot.repository.js';
import type { EventContext, SlotEventsService } from './events.service.js';

export interface ReserveInput {
  orderId: string;
  outletId: string;
  slotId: string;
  expiresAt: Date;
}

export type Rejected = { ok: false; reasonCode: SlotReasonCode; message: string };
export type ReserveOutcome =
  { ok: true; reservation: SlotReservationRecord; replay: boolean } | Rejected;
export type ConfirmOutcome =
  { ok: true; reservation: SlotReservationRecord; replay: boolean } | Rejected;
export interface ReleaseOutcome {
  reservation: SlotReservationRecord | null;
  /** True when nothing changed: the order was already released, expired, or never reserved. */
  noChange: boolean;
}

/**
 * Slot capacity reservations (planning.md sections 4 and 5). Every method runs inside the caller's
 * transaction `session`, so counters, the reservation row and the reply events commit together.
 * Business outcomes are returned (and announced with an event), never thrown; only infrastructure
 * failures throw, which makes the broker redeliver the command.
 *
 * Methods must not perform external I/O: `withTransaction` may run the callback more than once.
 */
export class SlotReservationService {
  constructor(
    private readonly configs: SlotConfigRepository,
    private readonly slots: SlotRepository,
    private readonly reservations: SlotReservationRepository,
    private readonly events: SlotEventsService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async reject(
    fields: {
      orderId: string;
      slotId?: string | undefined;
      outletId?: string | undefined;
      reasonCode: SlotReasonCode;
      message: string;
    },
    session: ClientSession,
    ctx: EventContext,
  ): Promise<Rejected> {
    await this.events.reservationFailed(fields, session, ctx);
    return { ok: false, reasonCode: fields.reasonCode, message: fields.message };
  }

  /**
   * Reserve in a transaction of its own, for callers that are not already inside one (tests and
   * direct internal use; the broker consumer passes its inbox transaction to `reserve`). Two
   * concurrent requests for the same order both pass the "no reservation yet" check; the unique
   * `orderId` index lets one win and aborts the other, whose hold is rolled back. The loser
   * repeats once and then finds the winner's reservation, so the order is held exactly once.
   */
  async reserveStandalone(input: ReserveInput, ctx: EventContext = {}): Promise<ReserveOutcome> {
    try {
      return await runInTransaction((session) => this.reserve(input, session, ctx));
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
      return runInTransaction((session) => this.reserve(input, session, ctx));
    }
  }

  async reserve(
    input: ReserveInput,
    session: ClientSession,
    ctx: EventContext = {},
  ): Promise<ReserveOutcome> {
    const now = this.clock();
    const requestHash = reserveRequestHash(input.outletId, input.slotId);
    const base = { orderId: input.orderId, slotId: input.slotId, outletId: input.outletId };

    const existing = await this.reservations.findByOrderId(input.orderId, session);
    if (existing) return this.replayReserve(existing, requestHash, base, session, ctx);

    if (input.expiresAt.getTime() <= now.getTime()) {
      return this.reject(
        { ...base, reasonCode: 'RESERVATION_EXPIRED', message: 'reservation deadline has passed' },
        session,
        ctx,
      );
    }
    const config = await this.configs.findById(input.outletId, session);
    if (!config) {
      return this.reject(
        { ...base, reasonCode: 'OUTLET_NOT_FOUND', message: `no schedule for ${input.outletId}` },
        session,
        ctx,
      );
    }
    if (!config.outletActive) {
      return this.reject(
        { ...base, reasonCode: 'OUTLET_INACTIVE', message: `outlet ${input.outletId} is inactive` },
        session,
        ctx,
      );
    }

    const slot = await this.slots.tryHold(
      input.slotId,
      input.outletId,
      now,
      config.cutoffMins,
      session,
    );
    if (!slot) {
      const { reasonCode, message } = await this.diagnoseRefusal(
        input,
        config.cutoffMins,
        now,
        session,
      );
      return this.reject({ ...base, reasonCode, message }, session, ctx);
    }

    const reservation = await this.reservations.insertHeld(
      {
        orderId: input.orderId,
        slotId: input.slotId,
        outletId: input.outletId,
        serviceDate: slot.serviceDate,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
        cutoffAt: new Date(slot.startsAt.getTime() - config.cutoffMins * 60_000),
        requestHash,
        expiresAt: input.expiresAt,
      },
      session,
    );
    await this.events.reserved(reservation, session, ctx);
    await this.events.slotUpdated(slot, session, ctx);
    return { ok: true, reservation, replay: false };
  }

  /** The conditional hold matched nothing: say which rule it was, most specific first. */
  private async diagnoseRefusal(
    input: ReserveInput,
    cutoffMins: number,
    now: Date,
    session: ClientSession,
  ): Promise<{ reasonCode: SlotReasonCode; message: string }> {
    const slot = await this.slots.findById(input.slotId, session);
    if (!slot || slot.outletId !== input.outletId) {
      return { reasonCode: 'SLOT_NOT_FOUND', message: `slot ${input.slotId} not found` };
    }
    if (slot.status === 'closed') return { reasonCode: 'SLOT_CLOSED', message: 'slot is closed' };
    if (slot.startsAt.getTime() <= now.getTime() + cutoffMins * 60_000) {
      return { reasonCode: 'SLOT_CUTOFF_PASSED', message: 'slot is past its booking cutoff' };
    }
    return { reasonCode: 'SLOT_FULL', message: 'slot has no places left' };
  }

  private async replayReserve(
    existing: SlotReservationRecord,
    requestHash: string,
    base: { orderId: string; slotId: string; outletId: string },
    session: ClientSession,
    ctx: EventContext,
  ): Promise<ReserveOutcome> {
    if (existing.state === 'RELEASED') {
      return this.reject(
        { ...base, reasonCode: 'ALREADY_RELEASED', message: 'order was already released' },
        session,
        ctx,
      );
    }
    if (existing.state === 'EXPIRED') {
      return this.reject(
        { ...base, reasonCode: 'RESERVATION_EXPIRED', message: 'reservation already expired' },
        session,
        ctx,
      );
    }
    if (existing.requestHash !== requestHash) {
      return this.reject(
        {
          ...base,
          reasonCode: 'DUPLICATE_PAYLOAD_MISMATCH',
          message: 'orderId reused with a different slot',
        },
        session,
        ctx,
      );
    }
    // Same order, same request: answer again with what is true now, change nothing.
    if (existing.state === 'CONFIRMED') await this.events.confirmed(existing, session, ctx);
    else await this.events.reserved(existing, session, ctx);
    return { ok: true, reservation: existing, replay: true };
  }

  async confirm(
    orderId: string,
    session: ClientSession,
    ctx: EventContext = {},
  ): Promise<ConfirmOutcome> {
    const now = this.clock();
    const existing = await this.reservations.findByOrderId(orderId, session);
    if (!existing) {
      return this.reject(
        { orderId, reasonCode: 'RESERVATION_NOT_FOUND', message: `no reservation for ${orderId}` },
        session,
        ctx,
      );
    }
    const base = { orderId, slotId: existing.slotId || undefined, outletId: existing.outletId };
    if (existing.state === 'CONFIRMED') {
      await this.events.confirmed(existing, session, ctx);
      return { ok: true, reservation: existing, replay: true };
    }
    if (existing.state === 'RELEASED') {
      return this.reject(
        { ...base, reasonCode: 'ALREADY_RELEASED', message: 'reservation was released' },
        session,
        ctx,
      );
    }
    if (existing.state === 'EXPIRED') {
      return this.reject(
        { ...base, reasonCode: 'RESERVATION_EXPIRED', message: 'reservation expired' },
        session,
        ctx,
      );
    }

    // HELD. Only a hold that is still within its deadline can be confirmed; the same state guard
    // is what the expiry worker uses, so exactly one of the two can win.
    const confirmed = await this.reservations.markConfirmed(orderId, now, session);
    if (!confirmed) {
      return this.reject(
        {
          ...base,
          reasonCode: 'RESERVATION_EXPIRED',
          message: 'reservation deadline has passed',
        },
        session,
        ctx,
      );
    }
    const slot = await this.slots.confirmHold(confirmed.slotId, session);
    if (!slot) {
      // A confirmed reservation with no held place means the counters are corrupt. Throwing
      // aborts the transaction (nothing is half-confirmed) and surfaces the problem.
      throw new Error(`slot counter invariant violated confirming ${orderId}`);
    }
    await this.events.confirmed(confirmed, session, ctx);
    await this.events.slotUpdated(slot, session, ctx);
    return { ok: true, reservation: confirmed, replay: false };
  }

  /** Always succeeds: releasing something unknown, already released or expired is well defined. */
  async release(
    orderId: string,
    session: ClientSession,
    ctx: EventContext = {},
    hint: { outletId?: string; slotId?: string } = {},
  ): Promise<ReleaseOutcome> {
    const now = this.clock();
    const before = await this.reservations.markReleased(orderId, session);
    if (before) {
      const slot =
        before.state === 'HELD'
          ? await this.slots.releaseHold(before.slotId, session)
          : await this.slots.releaseBooked(
              before.slotId,
              before.cutoffAt !== null && now.getTime() < before.cutoffAt.getTime(),
              session,
            );
      await this.events.released(orderId, { ...before, version: before.version + 1 }, session, ctx);
      if (slot) await this.events.slotUpdated(slot, session, ctx);
      return { reservation: before, noChange: false };
    }

    const existing = await this.reservations.findByOrderId(orderId, session);
    if (existing) {
      await this.events.released(orderId, existing, session, ctx);
      return { reservation: existing, noChange: true };
    }
    const tombstone = await this.reservations.insertTombstone(
      orderId,
      hint.outletId ?? '',
      hint.slotId ?? '',
      session,
    );
    await this.events.released(orderId, tombstone, session, ctx);
    return { reservation: tombstone, noChange: false };
  }

  /**
   * Expire one due hold and return its place to the pool. Returns null when none is due. The
   * `state: 'HELD'` guard means a concurrent confirm and this call cannot both succeed.
   */
  async expireOne(session: ClientSession): Promise<boolean> {
    const now = this.clock();
    const before = await this.reservations.expireOneDue(now, session);
    if (!before) return false;
    const slot = await this.slots.releaseHold(before.slotId, session);
    await this.events.expired({ ...before, version: before.version + 1 }, session);
    if (slot) await this.events.slotUpdated(slot, session);
    return true;
  }
}
