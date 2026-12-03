import type { OrderDto, OrderStatus } from '@canteenq/contracts';
import { derivePickupCode } from '../domain/pickup-code.js';
import type { OrderRecord } from '../models/order.model.js';

/** Statuses from which the owner is shown their pickup code (it is meaningless before PLACED). */
const CODE_VISIBLE: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
]);

export interface DtoOptions {
  /** True only for the student who owns the order. Staff and admins never see the code. */
  viewerIsOwner: boolean;
  pickupCodeSecret: string;
}

export function toOrderDto(o: OrderRecord, opts: DtoOptions): OrderDto {
  const id = o._id.toString();
  return {
    id,
    status: o.status,
    outletId: o.outletId,
    slotId: o.slotId,
    serviceDate: o.serviceDate,
    slotStartsAt: o.slotStartsAt.toISOString(),
    slotEndsAt: o.slotEndsAt.toISOString(),
    items: o.items.map((i) => ({
      menuItemId: i.menuItemId,
      name: i.name,
      pricePaise: i.pricePaise,
      qty: i.qty,
    })),
    totalPaise: o.totalPaise,
    tokenNumber: o.tokenNumber,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentStatus,
    failureReason: o.failureReason,
    pickupCode:
      opts.viewerIsOwner && CODE_VISIBLE.has(o.status)
        ? derivePickupCode(opts.pickupCodeSecret, id)
        : null,
    history: o.history.map((h) => ({ status: h.status, at: h.at.toISOString(), note: h.note })),
    // Cancellation is allowed only before the kitchen accepts the order (planning.md section 1).
    canCancel: opts.viewerIsOwner && o.status === 'PLACED',
    paymentRecorded: o.paymentStatus === 'PAID_AT_COUNTER',
    checkInAt: o.checkInAt?.toISOString() ?? null,
    readyAt: o.readyAt?.toISOString() ?? null,
    pickedUpAt: o.pickedUpAt?.toISOString() ?? null,
    version: o.version,
    createdAt: o.createdAt.toISOString(),
  };
}
