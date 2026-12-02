import { AppError } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { OutletRepository } from '../repositories/outlet.repository.js';
import type { ReservationRepository } from '../repositories/reservation.repository.js';
import { toReservationSnapshotDto } from '../services/inventory.service.js';
import { toOutletDto } from '../services/outlet.service.js';

const outletIdParam = z.object({ id: z.string().min(1).max(64) });
const orderIdParam = z.object({ orderId: z.string().min(1).max(128) });

/** Read-only lookups for other services' reconciliation (planning.md section 7 internal routes). */
export class InternalController {
  constructor(
    private readonly outlets: OutletRepository,
    private readonly reservations: ReservationRepository,
  ) {}

  outlet: RequestHandler = async (req, res) => {
    const { id } = outletIdParam.parse(req.params);
    const outlet = await this.outlets.findById(id);
    if (!outlet) throw AppError.notFound('Outlet not found');
    res.json({ success: true, data: toOutletDto(outlet) });
  };

  reservation: RequestHandler = async (req, res) => {
    const { orderId } = orderIdParam.parse(req.params);
    const reservation = await this.reservations.findByOrderId(orderId);
    if (!reservation) throw AppError.notFound('Reservation not found');
    res.json({ success: true, data: toReservationSnapshotDto(reservation) });
  };
}
