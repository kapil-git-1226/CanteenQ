import type { CartItem, CatalogReasonCode } from '@canteenq/contracts';
import { runInTransaction } from '@canteenq/http-common';
import type { ClientSession } from 'mongoose';
import { computeRequestHash, normalizeReservationItems } from '../domain/reservation.js';
import type { MenuItemRecord } from '../models/menu-item.model.js';
import type { StockReservationRecord } from '../models/reservation.model.js';
import type { InventoryRepository } from '../repositories/inventory.repository.js';
import type { MenuItemRepository } from '../repositories/menu-item.repository.js';
import type { ReservationRepository } from '../repositories/reservation.repository.js';
import { isDuplicateKeyError } from '../repositories/reservation.repository.js';
import type { OutletRepository } from '../repositories/outlet.repository.js';

/** Thrown only inside a transaction to force a rollback for a business reason; never escapes. */
export class ReservationRejected extends Error {
  constructor(
    public readonly reasonCode: CatalogReasonCode,
    message: string,
  ) {
    super(message);
    this.name = 'ReservationRejected';
  }
}

export interface ReserveInput {
  orderId: string;
  outletId: string;
  serviceDate: string;
  items: CartItem[];
  expiresAt: Date;
}

export type ReserveOutcome =
  | { ok: true; reservation: StockReservationRecord }
  | { ok: false; reasonCode: CatalogReasonCode; message: string };

export type ConfirmOutcome =
  | { ok: true; reservation: StockReservationRecord; already: boolean }
  | { ok: false; reasonCode: CatalogReasonCode; message: string };

export interface ReleaseOutcome {
  ok: true;
  reservation: StockReservationRecord | null;
  alreadyReleased: boolean;
}

export function toReservationSnapshotDto(r: StockReservationRecord) {
  return {
    orderId: r.orderId,
    reservationId: r._id.toString(),
    outletId: r.outletId,
    serviceDate: r.serviceDate ?? '',
    items: r.items,
    totalPaise: r.totalPaise,
    state: r.state,
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
  };
}

export class InventoryService {
  constructor(
    private readonly outlets: OutletRepository,
    private readonly menuItems: MenuItemRepository,
    private readonly inventory: InventoryRepository,
    private readonly reservations: ReservationRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /**
   * Reserve every item of a cart in one local transaction (planning.md section 4 and 5). Never
   * throws for a business reason; infra errors (connection loss, etc.) propagate so the caller's
   * at-least-once message delivery retries.
   */
  async reserve(input: ReserveInput): Promise<ReserveOutcome> {
    const items = normalizeReservationItems(input.items);
    const requestHash = computeRequestHash(input.outletId, input.serviceDate, items);

    const idempotent = await this.checkIdempotency(input.orderId, requestHash);
    if (idempotent) return idempotent;

    try {
      const reservation = await runInTransaction((session) =>
        this.reserveInTransaction(input, items, requestHash, session),
      );
      return { ok: true, reservation };
    } catch (err) {
      if (err instanceof ReservationRejected) {
        return { ok: false, reasonCode: err.reasonCode, message: err.message };
      }
      if (isDuplicateKeyError(err)) {
        // Another concurrent attempt with the same orderId committed first; reread its result.
        const existing = await this.reservations.findByOrderId(input.orderId);
        if (existing) {
          const replay = this.classifyExisting(existing, requestHash);
          if (replay) return replay;
        }
      }
      throw err;
    }
  }

  private async checkIdempotency(
    orderId: string,
    requestHash: string,
  ): Promise<ReserveOutcome | undefined> {
    const existing = await this.reservations.findByOrderId(orderId);
    if (!existing) return undefined;
    return this.classifyExisting(existing, requestHash) ?? undefined;
  }

  private classifyExisting(
    existing: StockReservationRecord,
    requestHash: string,
  ): ReserveOutcome | undefined {
    if (existing.state === 'RELEASED') {
      return { ok: false, reasonCode: 'ALREADY_RELEASED', message: 'order was already released' };
    }
    if (existing.state === 'EXPIRED') {
      return {
        ok: false,
        reasonCode: 'RESERVATION_EXPIRED',
        message: 'reservation already expired',
      };
    }
    if (existing.requestHash === requestHash) {
      return { ok: true, reservation: existing };
    }
    return {
      ok: false,
      reasonCode: 'DUPLICATE_PAYLOAD_MISMATCH',
      message: 'orderId reused with different items',
    };
  }

  private async reserveInTransaction(
    input: ReserveInput,
    items: ReturnType<typeof normalizeReservationItems>,
    requestHash: string,
    session: ClientSession,
  ): Promise<StockReservationRecord> {
    const outlet = await this.outlets.findById(input.outletId, session);
    if (!outlet)
      throw new ReservationRejected('OUTLET_NOT_FOUND', `outlet ${input.outletId} not found`);
    if (!outlet.active)
      throw new ReservationRejected('OUTLET_INACTIVE', `outlet ${input.outletId} is inactive`);

    const menuDocs = await this.menuItems.findManyByIds(
      items.map((i) => i.menuItemId),
      session,
    );
    const byId = new Map(menuDocs.map((m) => [m._id.toString(), m]));
    for (const it of items) {
      const m = byId.get(it.menuItemId);
      if (!m || m.outletId !== input.outletId || m.isDeleted) {
        throw new ReservationRejected('ITEM_NOT_FOUND', `menu item ${it.menuItemId} not found`);
      }
      if (!m.isAvailable) {
        throw new ReservationRejected(
          'ITEM_UNAVAILABLE',
          `menu item ${it.menuItemId} is unavailable`,
        );
      }
    }

    const snapshots: { menuItemId: string; name: string; pricePaise: number; qty: number }[] = [];
    let totalPaise = 0;
    for (const it of items) {
      const m = byId.get(it.menuItemId) as MenuItemRecord;
      if (m.dailyStockLimit !== null) {
        const ok = await this.inventory.tryReserve(
          input.outletId,
          it.menuItemId,
          input.serviceDate,
          it.qty,
          m.dailyStockLimit,
          session,
        );
        if (!ok) {
          throw new ReservationRejected(
            'INSUFFICIENT_STOCK',
            `insufficient stock for ${it.menuItemId}`,
          );
        }
      }
      snapshots.push({
        menuItemId: it.menuItemId,
        name: m.name,
        pricePaise: m.pricePaise,
        qty: it.qty,
      });
      totalPaise += m.pricePaise * it.qty;
    }

    return this.reservations.insert(
      {
        orderId: input.orderId,
        outletId: input.outletId,
        serviceDate: input.serviceDate,
        items: snapshots,
        totalPaise,
        expiresAt: input.expiresAt,
        requestHash,
      },
      session,
    );
  }

  /** Idempotent: a duplicate confirm on an already-CONFIRMED reservation succeeds without re-mutating stock. */
  async confirm(orderId: string): Promise<ConfirmOutcome> {
    try {
      const result = await runInTransaction(async (session) => {
        const existing = await this.reservations.findByOrderId(orderId, session);
        if (!existing)
          throw new ReservationRejected('RESERVATION_NOT_FOUND', `no reservation for ${orderId}`);
        if (existing.state === 'CONFIRMED') return { reservation: existing, already: true };
        if (existing.state === 'RELEASED')
          throw new ReservationRejected('ALREADY_RELEASED', 'reservation was released');
        if (existing.state === 'EXPIRED')
          throw new ReservationRejected('RESERVATION_EXPIRED', 'reservation expired');
        if (existing.expiresAt && existing.expiresAt.getTime() <= this.clock().getTime()) {
          throw new ReservationRejected('RESERVATION_EXPIRED', 'reservation expired');
        }
        const updated = await this.reservations.markConfirmed(orderId, this.clock(), session);
        if (!updated) {
          // Lost a race (expiry or release flipped state concurrently); classify the fresh state.
          const fresh = await this.reservations.findByOrderId(orderId, session);
          const reason: CatalogReasonCode =
            fresh?.state === 'RELEASED' ? 'ALREADY_RELEASED' : 'RESERVATION_EXPIRED';
          throw new ReservationRejected(reason, 'reservation state changed before confirmation');
        }
        for (const item of updated.items) {
          await this.inventory.confirmHold(
            updated.outletId,
            item.menuItemId,
            updated.serviceDate ?? '',
            item.qty,
            session,
          );
        }
        return { reservation: updated, already: false };
      });
      return { ok: true, reservation: result.reservation, already: result.already };
    } catch (err) {
      if (err instanceof ReservationRejected)
        return { ok: false, reasonCode: err.reasonCode, message: err.message };
      throw err;
    }
  }

  /** Always succeeds: releasing an unknown, already-released or confirmed order is well-defined. */
  async release(orderId: string, outletIdHint?: string): Promise<ReleaseOutcome> {
    const result = await runInTransaction(async (session) => {
      const before = await this.reservations.markReleased(orderId, session);
      if (before) {
        for (const item of before.items) {
          if (before.state === 'HELD') {
            await this.inventory.releaseHeld(
              before.outletId,
              item.menuItemId,
              before.serviceDate ?? '',
              item.qty,
              session,
            );
          } else {
            await this.inventory.releaseAllocated(
              before.outletId,
              item.menuItemId,
              before.serviceDate ?? '',
              item.qty,
              session,
            );
          }
        }
        return { reservation: before, alreadyReleased: false };
      }
      const existing = await this.reservations.findByOrderId(orderId, session);
      if (existing) return { reservation: existing, alreadyReleased: true };
      const tomb = await this.reservations.insertTombstone(orderId, outletIdHint ?? '', session);
      if (tomb) return { reservation: tomb, alreadyReleased: false };
      const reread = await this.reservations.findByOrderId(orderId, session);
      return { reservation: reread, alreadyReleased: true };
    });
    return { ok: true, reservation: result.reservation, alreadyReleased: result.alreadyReleased };
  }
}
