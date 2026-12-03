import type {
  OrderStatus,
  OrderStatusChangeRequest,
  PickupLookup,
  PickupRequest,
} from '@canteenq/contracts';
import { AppError, runInTransaction } from '@canteenq/http-common';
import {
  EVENT_FOR_STATUS,
  pickupBlocker,
  serviceDateOf,
  sourceStatusFor,
  type PickupBlocker,
} from '../domain/kitchen.js';
import { hashPickupCode } from '../domain/pickup-code.js';
import type { OrderRecord } from '../models/order.model.js';
import type { OrderRepository } from '../repositories/order.repository.js';
import type { OrderEventsService } from './events.service.js';

export interface Actor {
  sub: string;
  role: 'student' | 'staff' | 'admin';
  outletId?: string | undefined;
}

const ACTIVE: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

const conflict = (reason: string, extra: Record<string, unknown> = {}) =>
  new AppError('CONFLICT', 'This order changed, please refresh', { reason, ...extra });

/**
 * Kitchen and pickup operations. Every state change is a compare-and-set on the status (and on
 * the version staff saw), written with its event in one transaction, so two staff members, a
 * cancelling student and the no-show worker can never both win the same order.
 */
export class KitchenService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: OrderEventsService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Staff of the order's outlet, or an admin. Anyone else is refused. */
  private assertScope(actor: Actor, outletId: string): void {
    if (actor.role === 'admin') return;
    if (actor.role === 'staff' && actor.outletId === outletId) return;
    throw new AppError('FORBIDDEN', 'No access to this outlet');
  }

  private async load(id: string): Promise<OrderRecord> {
    const order = await this.orders.findById(id);
    if (!order) throw AppError.notFound('Order not found');
    return order;
  }

  async list(
    actor: Actor,
    outletId: string,
    statuses: OrderStatus[] | undefined,
    slotId: string | undefined,
    serviceDate?: string,
  ): Promise<OrderRecord[]> {
    this.assertScope(actor, outletId);
    return this.orders.listForKitchen(
      outletId,
      serviceDate ?? serviceDateOf(this.clock()),
      statuses ?? ACTIVE,
      slotId,
    );
  }

  /** Accept, start preparing or mark ready. One step at a time, guarded by status and version. */
  async changeStatus(
    actor: Actor,
    orderId: string,
    req: OrderStatusChangeRequest,
  ): Promise<OrderRecord> {
    const current = await this.load(orderId);
    this.assertScope(actor, current.outletId);
    const now = this.clock();
    const updated = await runInTransaction(async (session) => {
      const next = await this.orders.transition(
        orderId,
        sourceStatusFor(req.status),
        {
          status: req.status,
          note: `Marked ${req.status.toLowerCase()} by staff`,
          expectedVersion: req.expectedVersion,
          ...(req.status === 'READY' ? { set: { readyAt: now } } : {}),
        },
        now,
        session,
      );
      if (next) await this.events.orderEvent(EVENT_FOR_STATUS[req.status], next, session);
      return next;
    });
    if (updated) return updated;
    const latest = await this.load(orderId);
    throw conflict(
      latest.version !== req.expectedVersion ? 'STALE_VERSION' : 'INVALID_TRANSITION',
      { status: latest.status, version: latest.version },
    );
  }

  /** Find the order a customer is showing, without changing anything. */
  async verify(
    actor: Actor,
    lookup: PickupLookup,
  ): Promise<{ order: OrderRecord; blocker: PickupBlocker | null }> {
    this.assertScope(actor, lookup.outletId);
    const order =
      lookup.code !== undefined
        ? await this.orders.findByCodeHash(lookup.outletId, hashPickupCode(lookup.code))
        : await this.orders.findByToken(
            lookup.outletId,
            lookup.serviceDate ?? serviceDateOf(this.clock()),
            lookup.token!,
          );
    // Same answer for "no such order" and "not yours to see", so the endpoint cannot be probed.
    if (!order) throw AppError.notFound('No matching order for this outlet and day');
    return { order, blocker: pickupBlocker(order) };
  }

  /** Hand the food over: READY to PICKED_UP, only once the payment is recorded. */
  async pickup(actor: Actor, orderId: string, req: PickupRequest): Promise<OrderRecord> {
    const current = await this.load(orderId);
    this.assertScope(actor, current.outletId);
    if (req.code === undefined && req.token === undefined) {
      throw AppError.validation('Give the pickup code or the token number', {
        reason: 'IDENTITY_REQUIRED',
      });
    }
    const matches =
      (req.code !== undefined && current.pickupCodeHash === hashPickupCode(req.code)) ||
      (req.token !== undefined && current.tokenNumber === req.token);
    if (!matches) throw AppError.notFound('No matching order for this code or token');

    const blocker = pickupBlocker(current);
    if (blocker) {
      throw conflict(blocker, { status: current.status, version: current.version });
    }
    const now = this.clock();
    const updated = await runInTransaction(async (session) => {
      const next = await this.orders.transition(
        orderId,
        'READY',
        {
          status: 'PICKED_UP',
          note: 'Picked up',
          expectedVersion: req.expectedVersion,
          set: { pickedUpAt: now },
        },
        now,
        session,
      );
      if (next) await this.events.orderEvent('order.picked_up', next, session);
      return next;
    });
    if (updated) return updated;
    const latest = await this.load(orderId);
    const again = pickupBlocker(latest);
    throw conflict(again ?? 'STALE_VERSION', { status: latest.status, version: latest.version });
  }

  /** Record that the customer paid at the counter. Repeating it is answered, not refused. */
  async recordCounterPayment(
    actor: Actor,
    orderId: string,
    expectedVersion: number,
  ): Promise<OrderRecord> {
    const current = await this.load(orderId);
    this.assertScope(actor, current.outletId);
    if (current.paymentStatus === 'PAID_AT_COUNTER') return current;
    const updated = await this.orders.recordCounterPayment(
      orderId,
      expectedVersion,
      actor.sub,
      this.clock(),
    );
    if (updated) return updated;
    const latest = await this.load(orderId);
    if (latest.paymentStatus === 'PAID_AT_COUNTER') return latest;
    throw conflict(
      latest.version !== expectedVersion ? 'STALE_VERSION' : 'PAYMENT_NOT_RECORDABLE',
      { status: latest.status, version: latest.version },
    );
  }

  /** Optional arrival record, by the owner or by the outlet's staff. The first one is kept. */
  async checkIn(actor: Actor, orderId: string): Promise<OrderRecord> {
    const current = await this.load(orderId);
    if (actor.role === 'student') {
      if (current.userId !== actor.sub) throw AppError.notFound('Order not found');
    } else {
      this.assertScope(actor, current.outletId);
    }
    if (current.checkInAt) return current;
    const updated = await this.orders.recordCheckIn(orderId, this.clock());
    if (updated) return updated;
    const latest = await this.load(orderId);
    if (latest.checkInAt) return latest;
    throw conflict('ORDER_NOT_ACTIVE', { status: latest.status });
  }

  /** Public board: token numbers being prepared or ready. Nothing that identifies a person. */
  async display(outletId: string) {
    const serviceDate = serviceDateOf(this.clock());
    return { outletId, serviceDate, ...(await this.orders.displayTokens(outletId, serviceDate)) };
  }
}
