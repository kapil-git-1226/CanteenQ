import {
  type GenerateSlotsResult,
  type PatchSlotRequest,
  type SlotConfigDto,
  type SlotDto,
  type UpdateSlotConfigRequest,
} from '@canteenq/contracts';
import { AppError, runInTransaction } from '@canteenq/http-common';
import { crowdLevel, buildSlotGrid, unavailableReason } from '../domain/slot-grid.js';
import { addDays, isValidServiceDate, serviceDateOf, wallTimeToUtc } from '../domain/zoned-time.js';
import type { SlotConfigRecord } from '../models/slot-config.model.js';
import type { SlotRecord } from '../models/slot.model.js';
import type { SlotConfigRepository } from '../repositories/slot-config.repository.js';
import type { GeneratedSlot, SlotRepository } from '../repositories/slot.repository.js';
import type { SlotEventsService } from './events.service.js';
import type { OutletProjectionService } from './outlet-projection.service.js';

export function toSlotConfigDto(c: SlotConfigRecord): SlotConfigDto {
  return {
    outletId: c._id,
    openTime: c.openTime,
    closeTime: c.closeTime,
    timezone: c.timezone,
    outletActive: c.outletActive,
    durationMins: c.durationMins,
    defaultCapacity: c.defaultCapacity,
    cutoffMins: c.cutoffMins,
    version: c.version,
  };
}

export function toSlotDto(slot: SlotRecord, config: SlotConfigRecord, now: Date): SlotDto {
  const reason = unavailableReason(slot, config.outletActive, config.cutoffMins, now);
  return {
    id: slot._id.toString(),
    outletId: slot.outletId,
    serviceDate: slot.serviceDate,
    startTime: slot.startTime,
    endTime: slot.endTime,
    startsAt: slot.startsAt.toISOString(),
    endsAt: slot.endsAt.toISOString(),
    bookingClosesAt: new Date(slot.startsAt.getTime() - config.cutoffMins * 60_000).toISOString(),
    capacity: slot.capacity,
    held: slot.held,
    booked: slot.booked,
    remaining: Math.max(0, slot.capacity - slot.held - slot.booked),
    status: slot.status,
    crowd: crowdLevel(slot.held, slot.booked, slot.capacity),
    bookable: reason === null,
    unavailableReason: reason,
    version: slot.version,
  };
}

/** Slot configuration, generation and admin edits. */
export class SlotScheduleService {
  constructor(
    private readonly configs: SlotConfigRepository,
    private readonly slots: SlotRepository,
    private readonly events: SlotEventsService,
    private readonly projection: OutletProjectionService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private async requireConfig(outletId: string): Promise<SlotConfigRecord> {
    const config = await this.configs.findById(outletId);
    if (!config) throw AppError.notFound('This outlet has no pickup schedule yet');
    return config;
  }

  async getConfig(outletId: string): Promise<SlotConfigDto> {
    return toSlotConfigDto(await this.requireConfig(outletId));
  }

  /**
   * Set the scheduling fields. If this service has not seen the outlet yet, the catalog is asked
   * for it first, so an admin can configure an outlet created moments ago. Changes apply to slots
   * generated afterwards; existing slots keep the window and capacity they were created with.
   */
  async updateConfig(outletId: string, input: UpdateSlotConfigRequest): Promise<SlotConfigDto> {
    if (!(await this.configs.findById(outletId))) {
      let result;
      try {
        result = await this.projection.refresh(outletId);
      } catch {
        throw AppError.unavailable('Cannot reach the catalog to load this outlet, try again');
      }
      if (result === 'missing') throw AppError.notFound('Outlet not found');
    }
    const updated = await this.configs.updateScheduling(outletId, input);
    if (!updated) throw AppError.notFound('Outlet not found');
    return toSlotConfigDto(updated);
  }

  async listSlots(
    outletId: string,
    date: string | undefined,
  ): Promise<{ slots: SlotDto[]; serviceDate: string }> {
    const config = await this.requireConfig(outletId);
    const now = this.clock();
    const serviceDate = date ?? serviceDateOf(now, config.timezone);
    if (!isValidServiceDate(serviceDate)) throw AppError.validation('Invalid date');
    const rows = await this.slots.listForDate(outletId, serviceDate);
    return { slots: rows.map((s) => toSlotDto(s, config, now)), serviceDate };
  }

  /**
   * Create any missing slots for `days` service dates starting today. Existing slots are never
   * rewritten, so running this twice (or from two instances) creates nothing the second time.
   * Windows that already started are skipped: nobody can book them.
   */
  async generate(outletId: string, days: number): Promise<GenerateSlotsResult> {
    const config = await this.requireConfig(outletId);
    if (!config.outletActive) {
      throw new AppError('CONFLICT', 'Outlet is inactive; slots are not generated', {
        reason: 'OUTLET_INACTIVE',
      });
    }
    return this.generateForConfig(config, days);
  }

  async generateForConfig(config: SlotConfigRecord, days: number): Promise<GenerateSlotsResult> {
    const now = this.clock();
    const today = serviceDateOf(now, config.timezone);
    const dates = Array.from({ length: days }, (_, i) => addDays(today, i));
    const grid = buildSlotGrid(config.openTime, config.closeTime, config.durationMins);

    const wanted: GeneratedSlot[] = [];
    for (const serviceDate of dates) {
      for (const w of grid) {
        const startsAt = wallTimeToUtc(serviceDate, w.startTime, config.timezone);
        if (startsAt.getTime() <= now.getTime()) continue;
        wanted.push({
          outletId: config._id,
          serviceDate,
          startTime: w.startTime,
          endTime: w.endTime,
          startsAt,
          endsAt: wallTimeToUtc(serviceDate, w.endTime, config.timezone),
          capacity: config.defaultCapacity,
        });
      }
    }
    const created = await this.slots.insertMissing(wanted);
    return { dates, created, existing: wanted.length - created };
  }

  /** Worker entry point: every active outlet gets its window filled. */
  async generateForAllActive(days: number): Promise<{ outlets: number; created: number }> {
    let created = 0;
    let outlets = 0;
    for (const config of await this.configs.listAll()) {
      if (!config.outletActive) continue;
      outlets += 1;
      created += (await this.generateForConfig(config, days)).created;
    }
    return { outlets, created };
  }

  /** Edit one slot. Capacity below held + booked is a 409; closing keeps existing bookings. */
  async patchSlot(slotId: string, patch: PatchSlotRequest): Promise<SlotDto> {
    const now = this.clock();
    for (let attempt = 0; attempt < 3; attempt++) {
      const slot = await this.slots.findById(slotId);
      if (!slot) throw AppError.notFound('Slot not found');
      if (patch.capacity !== undefined && patch.capacity < slot.held + slot.booked) {
        throw this.belowCommitted();
      }
      const updated = await runInTransaction(async (session) => {
        const row = await this.slots.patch(slotId, slot.version, patch, session);
        if (row) await this.events.slotUpdated(row, session);
        return row;
      });
      if (updated) return toSlotDto(updated, await this.requireConfig(slot.outletId), now);
      // No match: someone else changed the slot, or capacity no longer covers the commitments.
      const fresh = await this.slots.findById(slotId);
      if (!fresh) throw AppError.notFound('Slot not found');
      if (patch.capacity !== undefined && patch.capacity < fresh.held + fresh.booked) {
        throw this.belowCommitted();
      }
    }
    throw new AppError('CONFLICT', 'Slot changed while updating, please retry', {
      reason: 'SLOT_UPDATE_CONFLICT',
    });
  }

  private belowCommitted(): AppError {
    return new AppError('CONFLICT', 'Capacity cannot be lower than places already held or booked', {
      reason: 'CAPACITY_BELOW_COMMITTED',
    });
  }
}
