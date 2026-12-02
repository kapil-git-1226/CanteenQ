import { AppError } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { SlotReservationRecord } from '../models/slot-reservation.model.js';
import type { SlotReservationRepository } from '../repositories/reservation.repository.js';
import type { SlotConfigRepository } from '../repositories/slot-config.repository.js';
import type { SlotRepository } from '../repositories/slot.repository.js';
import { toSlotDto } from '../services/schedule.service.js';

const slotIdParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i) });
const orderIdParam = z.object({ orderId: z.string().min(1).max(128) });

export function toSlotReservationDto(r: SlotReservationRecord) {
  return {
    orderId: r.orderId,
    reservationId: r._id.toString(),
    slotId: r.slotId,
    outletId: r.outletId,
    serviceDate: r.serviceDate,
    startsAt: r.startsAt?.toISOString() ?? null,
    endsAt: r.endsAt?.toISOString() ?? null,
    state: r.state,
    expiresAt: r.expiresAt?.toISOString() ?? null,
  };
}

/** Read-only lookups for other services' reconciliation (planning.md section 7 internal routes). */
export class InternalController {
  constructor(
    private readonly slots: SlotRepository,
    private readonly configs: SlotConfigRepository,
    private readonly reservations: SlotReservationRepository,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  slot: RequestHandler = async (req, res) => {
    const { id } = slotIdParam.parse(req.params);
    const slot = await this.slots.findById(id);
    const config = slot ? await this.configs.findById(slot.outletId) : null;
    if (!slot || !config) throw AppError.notFound('Slot not found');
    res.json({ success: true, data: toSlotDto(slot, config, this.clock()) });
  };

  reservation: RequestHandler = async (req, res) => {
    const { orderId } = orderIdParam.parse(req.params);
    const reservation = await this.reservations.findByOrderId(orderId);
    if (!reservation) throw AppError.notFound('Reservation not found');
    res.json({ success: true, data: toSlotReservationDto(reservation) });
  };
}
