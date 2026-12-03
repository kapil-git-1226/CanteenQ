import {
  counterPaymentRequestSchema,
  orderStatusChangeRequestSchema,
  outletIdSchema,
  pickupLookupSchema,
  pickupRequestSchema,
  staffOrderQuerySchema,
} from '@canteenq/contracts';
import { getAuth } from '@canteenq/http-common';
import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { OrderServices } from '../services/container.js';
import type { Actor } from '../services/kitchen.service.js';
import { toOrderDto } from '../services/order-dto.js';

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid order id') });

const actorOf = (res: Response): Actor => {
  const a = getAuth(res);
  return { sub: a.sub, role: a.role, outletId: a.outletId };
};

/** Staff and pickup endpoints. Authorization (role and outlet scope) lives in `KitchenService`. */
export class KitchenController {
  constructor(
    private readonly services: OrderServices,
    private readonly pickupCodeSecret: string,
  ) {}

  /** Staff and admins never receive the pickup code. */
  private dto = (order: Parameters<typeof toOrderDto>[0]) =>
    toOrderDto(order, { viewerIsOwner: false, pickupCodeSecret: this.pickupCodeSecret });

  list: RequestHandler = async (req, res) => {
    const q = staffOrderQuerySchema.parse(req.query);
    const orders = await this.services.kitchen.list(
      actorOf(res),
      q.outletId,
      q.status as never,
      q.slotId,
      q.serviceDate,
    );
    res.json({ success: true, data: orders.map(this.dto) });
  };

  changeStatus: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = orderStatusChangeRequestSchema.parse(req.body);
    const order = await this.services.kitchen.changeStatus(actorOf(res), id, body);
    res.json({ success: true, data: { order: this.dto(order) } });
  };

  verify: RequestHandler = async (req, res) => {
    const lookup = pickupLookupSchema.parse(req.body);
    const { order, blocker } = await this.services.kitchen.verify(actorOf(res), lookup);
    res.json({
      success: true,
      data: { order: this.dto(order), canPickUp: blocker === null, blocker },
    });
  };

  pickup: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = pickupRequestSchema.parse(req.body);
    const order = await this.services.kitchen.pickup(actorOf(res), id, body);
    res.json({ success: true, data: { order: this.dto(order) } });
  };

  counterPayment: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { expectedVersion } = counterPaymentRequestSchema.parse(req.body);
    const order = await this.services.kitchen.recordCounterPayment(
      actorOf(res),
      id,
      expectedVersion,
    );
    res.json({ success: true, data: { order: this.dto(order) } });
  };

  checkIn: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = actorOf(res);
    const order = await this.services.kitchen.checkIn(actor, id);
    // The owner sees their own order in full; staff see it without the code.
    res.json({
      success: true,
      data: {
        order:
          actor.role === 'student'
            ? toOrderDto(order, { viewerIsOwner: true, pickupCodeSecret: this.pickupCodeSecret })
            : this.dto(order),
      },
    });
  };

  /** Public, unauthenticated: token numbers only. */
  display: RequestHandler = async (req, res) => {
    const outletId = outletIdSchema.parse(req.params['outletId']);
    res.json({ success: true, data: await this.services.kitchen.display(outletId) });
  };
}
