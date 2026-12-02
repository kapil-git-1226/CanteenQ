import type { CreateOutletRequest, OutletDto, UpdateOutletRequest } from '@canteenq/contracts';
import { AppError } from '@canteenq/http-common';
import type { OutletRecord } from '../models/outlet.model.js';
import { DuplicateOutletError, type OutletRepository } from '../repositories/outlet.repository.js';
import type { CatalogEventsService } from './events.service.js';

export function toOutletDto(o: OutletRecord): OutletDto {
  return {
    id: o._id,
    name: o.name,
    location: o.location,
    timezone: o.timezone,
    openTime: o.openTime,
    closeTime: o.closeTime,
    active: o.active,
    configVersion: o.configVersion,
  };
}

export class OutletService {
  constructor(
    private readonly outlets: OutletRepository,
    private readonly events: CatalogEventsService,
  ) {}

  async create(input: CreateOutletRequest): Promise<OutletDto> {
    try {
      const outlet = await this.outlets.create({
        outletId: input.outletId,
        name: input.name,
        location: input.location,
        timezone: input.timezone,
        openTime: input.openTime,
        closeTime: input.closeTime,
      });
      await this.events.outletUpdated(outlet._id, outlet.active, outlet.configVersion);
      return toOutletDto(outlet);
    } catch (err) {
      if (err instanceof DuplicateOutletError) {
        throw new AppError('CONFLICT', 'Outlet id already exists', { reason: 'OUTLET_ID_TAKEN' });
      }
      throw err;
    }
  }

  async get(outletId: string): Promise<OutletDto> {
    const outlet = await this.outlets.findById(outletId);
    if (!outlet) throw AppError.notFound('Outlet not found');
    return toOutletDto(outlet);
  }

  async list(page: number, limit: number): Promise<{ items: OutletDto[]; total: number }> {
    const { items, total } = await this.outlets.list(page, limit);
    return { items: items.map(toOutletDto), total };
  }

  /**
   * Config changes apply only going forward (planning.md section 4): this never rewrites an
   * already-materialized date's inventory or an already-generated slot (Phase 3).
   */
  async update(outletId: string, patch: UpdateOutletRequest): Promise<OutletDto> {
    const updated = await this.outlets.update(outletId, patch);
    if (!updated) throw AppError.notFound('Outlet not found');
    await this.events.outletUpdated(updated._id, updated.active, updated.configVersion);
    return toOutletDto(updated);
  }
}
