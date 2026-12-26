import {
  availabilityPatchRequestSchema,
  createMenuItemRequestSchema,
  menuQuerySchema,
  stockPatchRequestSchema,
  updateMenuItemRequestSchema,
} from '@canteenq/contracts';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { MenuService } from '../services/menu.service.js';
import type { OutletService } from '../services/outlet.service.js';

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid menu item id') });
const outletParam = z.object({ id: z.string().min(1).max(64) });

export class MenuController {
  constructor(
    private readonly menu: MenuService,
    private readonly outlets: OutletService,
  ) {}

  preview: RequestHandler = async (_req, res) => {
    const { items: outlets } = await this.outlets.list(1, 100);
    const outlet = outlets.find((item) => item.active);
    const query = menuQuerySchema.parse({ limit: 100 });
    const items = outlet ? (await this.menu.list(outlet.id, query)).items : [];
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      outlet: outlet?.name ?? null,
      items: items
        .filter((item) => item.isAvailable)
        .map(({ name, pricePaise }) => ({ name, pricePaise })),
    });
  };

  create: RequestHandler = async (req, res) => {
    const input = createMenuItemRequestSchema.parse(req.body);
    const item = await this.menu.create(input);
    res.status(201).json({ success: true, data: { item } });
  };

  list: RequestHandler = async (req, res) => {
    const { id: outletId } = outletParam.parse(req.params);
    const query = menuQuerySchema.parse(req.query);
    const { items, total } = await this.menu.list(outletId, query);
    res.json({ success: true, data: items, meta: { page: query.page, limit: query.limit, total } });
  };

  update: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const input = updateMenuItemRequestSchema.parse(req.body);
    const item = await this.menu.update(id, input);
    res.json({ success: true, data: { item } });
  };

  remove: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const item = await this.menu.softDelete(id);
    res.json({ success: true, data: { item } });
  };

  setAvailability: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { isAvailable } = availabilityPatchRequestSchema.parse(req.body);
    const item = await this.menu.setAvailability(id, isAvailable);
    res.json({ success: true, data: { item } });
  };

  setStock: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { serviceDate, newLimit } = stockPatchRequestSchema.parse(req.body);
    const item = await this.menu.adjustStock(id, serviceDate, newLimit);
    res.json({ success: true, data: { item } });
  };
}
