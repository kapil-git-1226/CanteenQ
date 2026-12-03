import { AppError } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import type { OrderServices } from '../services/container.js';

/** Internal reads, behind service tokens (never routed by the gateway). */
export class InternalController {
  constructor(private readonly services: OrderServices) {}

  /**
   * Who owns an order and where it belongs. The notification service uses it to decide who may
   * join an order's room. Only ids and the status: nothing the owner would not already know.
   */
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
