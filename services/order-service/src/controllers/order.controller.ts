import {
  checkoutRequestSchema,
  idempotencyKeySchema,
  orderListQuerySchema,
  pickupRecommendationRequestSchema,
} from '@canteenq/contracts';
import { AppError, getAuth, getRequestId } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { OrderServices } from '../services/container.js';
import { toOrderDto } from '../services/order-dto.js';

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid order id') });

export class OrderController {
  constructor(
    private readonly services: OrderServices,
    private readonly pickupCodeSecret: string,
  ) {}

  private dto = (order: Parameters<typeof toOrderDto>[0], viewerIsOwner: boolean) =>
    toOrderDto(order, { viewerIsOwner, pickupCodeSecret: this.pickupCodeSecret });

  recommendPickup: RequestHandler = async (req, res) => {
    const body = pickupRecommendationRequestSchema.parse(req.body);
    const recommendedSlotId = await this.services.pickupRecommendation
      ?.recommend(body, req.get('authorization') ?? '', getRequestId(req))
      .catch(() => null);
    res.json({ success: true, data: { recommendedSlotId: recommendedSlotId ?? null } });
  };

  /** `POST /orders`: accepted asynchronously (202); the outcome is read from the order. */
  create: RequestHandler = async (req, res) => {
    const auth = getAuth(res);
    const header = req.get('idempotency-key');
    const key = idempotencyKeySchema.safeParse(header);
    if (!key.success) {
      throw AppError.validation('An Idempotency-Key header containing a UUID is required', {
        reason: 'IDEMPOTENCY_KEY_REQUIRED',
      });
    }
    const body = checkoutRequestSchema.parse(req.body);
    const { order } = await this.services.checkout.create(
      auth.sub,
      key.data,
      body,
      getRequestId(req),
    );
    const id = order._id.toString();
    res.status(202).json({
      success: true,
      data: { orderId: id, status: order.status, statusUrl: `/api/v1/orders/${id}` },
    });
  };

  mine: RequestHandler = async (req, res) => {
    const auth = getAuth(res);
    const { page, limit, status } = orderListQuerySchema.parse(req.query);
    const { items, total } = await this.services.orders.listByUser(auth.sub, page, limit, status);
    res.json({
      success: true,
      data: items.map((o) => this.dto(o, true)),
      meta: { page, limit, total },
    });
  };

  /**
   * The owner sees their order including the pickup code. Staff of the order's outlet and admins
   * see it without the code. Anyone else gets 404, so order ids do not leak existence.
   */
  get: RequestHandler = async (req, res) => {
    const auth = getAuth(res);
    const { id } = idParam.parse(req.params);
    const order = await this.services.orders.findById(id);
    if (!order) throw AppError.notFound('Order not found');

    if (auth.role === 'student') {
      if (order.userId !== auth.sub) throw AppError.notFound('Order not found');
      res.json({ success: true, data: { order: this.dto(order, true) } });
      return;
    }
    const allowed =
      auth.role === 'admin' || (auth.role === 'staff' && auth.outletId === order.outletId);
    if (!allowed) throw new AppError('FORBIDDEN', 'No access to this outlet');
    res.json({ success: true, data: { order: this.dto(order, false) } });
  };

  cancel: RequestHandler = async (req, res) => {
    const auth = getAuth(res);
    const { id } = idParam.parse(req.params);
    const order = await this.services.checkout.cancel(auth.sub, id);
    res.status(202).json({ success: true, data: { order: this.dto(order, true) } });
  };
}
