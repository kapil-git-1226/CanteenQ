import { AppError } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import type { OrderServices } from '../services/container.js';
import { orderSnapshot } from '../services/events.service.js';

/** Internal reads, behind service tokens (never routed by the gateway). */
export class InternalController {
  constructor(private readonly services: OrderServices) {}

  /**
   * What the payment service needs before it lets a customer try again: the owner, whether the
   * order is still waiting for payment, how long it has, and the authoritative amount.
   */
  checkout: RequestHandler = async (req, res) => {
    const id = String(req.params['id'] ?? '');
    const order = await this.services.orders.findById(id);
    if (!order) throw AppError.notFound('Order not found');
    const saga = await this.services.sagas.findByOrderAndKind(id, 'checkout');
    res.json({
      success: true,
      data: {
        orderId: order._id.toString(),
        userId: order.userId,
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalPaise: order.totalPaise,
        awaitingPayment:
          order.status === 'PENDING_CHECKOUT' &&
          saga?.state === 'RUNNING' &&
          saga.step === 'PAYMENT',
        deadline: saga?.deadline.toISOString() ?? null,
      },
    });
  };

  /**
   * Who owns an order and where it belongs. The notification service uses it to decide who may
   * join an order's room. Only ids and the status: nothing the owner would not already know.
   */
  /** A page of order snapshots for rebuilding the analytics projection (`?after=<id>&limit=`). */
  snapshots: RequestHandler = async (req, res) => {
    const after = typeof req.query['after'] === 'string' ? req.query['after'] : null;
    if (after !== null && !/^[0-9a-f]{24}$/i.test(after)) {
      throw AppError.validation('invalid cursor');
    }
    const limit = Math.min(500, Math.max(1, Number(req.query['limit'] ?? 200) || 200));
    const page = await this.services.orders.listSnapshotPage(after, limit);
    res.json({
      success: true,
      data: page.map(orderSnapshot),
      meta: { next: page.length === limit ? page[page.length - 1]!._id.toString() : null },
    });
  };

  access: RequestHandler = async (req, res) => {
    const id = String(req.params['id'] ?? '');
    const order = await this.services.orders.findById(id);
    if (!order) throw AppError.notFound('Order not found');
    res.json({
      success: true,
      data: {
        orderId: order._id.toString(),
        userId: order.userId,
        outletId: order.outletId,
        status: order.status,
        version: order.version,
      },
    });
  };
}
