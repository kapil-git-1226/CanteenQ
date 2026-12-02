import {
  createOutletRequestSchema,
  outletListQuerySchema,
  updateOutletRequestSchema,
} from '@canteenq/contracts';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { OutletService } from '../services/outlet.service.js';

const idParam = z.object({ id: z.string().min(1).max(64) });

export class OutletController {
  constructor(private readonly outlets: OutletService) {}

  create: RequestHandler = async (req, res) => {
    const input = createOutletRequestSchema.parse(req.body);
    const outlet = await this.outlets.create(input);
    res.status(201).json({ success: true, data: { outlet } });
  };

  get: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const outlet = await this.outlets.get(id);
    res.json({ success: true, data: { outlet } });
  };

  list: RequestHandler = async (req, res) => {
    const query = outletListQuerySchema.parse(req.query);
    const { items, total } = await this.outlets.list(query.page, query.limit);
    res.json({ success: true, data: items, meta: { page: query.page, limit: query.limit, total } });
  };

  update: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateOutletRequestSchema.parse(req.body);
    const outlet = await this.outlets.update(id, input);
    res.json({ success: true, data: { outlet } });
  };
}
