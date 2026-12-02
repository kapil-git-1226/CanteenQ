import {
  generateSlotsRequestSchema,
  patchSlotRequestSchema,
  slotListQuerySchema,
  slotOutletParamSchema,
  updateSlotConfigRequestSchema,
} from '@canteenq/contracts';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { SlotScheduleService } from '../services/schedule.service.js';

const slotIdParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid slot id') });

export class SlotController {
  constructor(private readonly schedule: SlotScheduleService) {}

  list: RequestHandler = async (req, res) => {
    const { id } = slotOutletParamSchema.parse(req.params);
    const { date } = slotListQuerySchema.parse(req.query);
    const { slots, serviceDate } = await this.schedule.listSlots(id, date);
    res.json({ success: true, data: slots, meta: { serviceDate, total: slots.length } });
  };

  getConfig: RequestHandler = async (req, res) => {
    const { id } = slotOutletParamSchema.parse(req.params);
    res.json({ success: true, data: await this.schedule.getConfig(id) });
  };

  putConfig: RequestHandler = async (req, res) => {
    const { id } = slotOutletParamSchema.parse(req.params);
    const input = updateSlotConfigRequestSchema.parse(req.body);
    res.json({ success: true, data: await this.schedule.updateConfig(id, input) });
  };

  generate: RequestHandler = async (req, res) => {
    const { id } = slotOutletParamSchema.parse(req.params);
    const { days } = generateSlotsRequestSchema.parse(req.body ?? {});
    res.json({ success: true, data: await this.schedule.generate(id, days) });
  };

  patch: RequestHandler = async (req, res) => {
    const { id } = slotIdParam.parse(req.params);
    const patch = patchSlotRequestSchema.parse(req.body);
    res.json({ success: true, data: { slot: await this.schedule.patchSlot(id, patch) } });
  };
}
