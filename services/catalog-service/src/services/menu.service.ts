import type {
  CreateMenuItemRequest,
  MenuItemDto,
  MenuQuery,
  UpdateMenuItemRequest,
} from '@canteenq/contracts';
import { AppError, runInTransaction } from '@canteenq/http-common';
import { isValidServiceDateFormat, todayServiceDate } from '../domain/service-date.js';
import type { MenuItemRecord } from '../models/menu-item.model.js';
import type { InventoryRepository } from '../repositories/inventory.repository.js';
import type { MenuItemRepository } from '../repositories/menu-item.repository.js';
import type { OutletRepository } from '../repositories/outlet.repository.js';
import type { CatalogEventsService } from './events.service.js';

export function toMenuItemDto(m: MenuItemRecord, todayAvailable?: number | null): MenuItemDto {
  return {
    id: m._id.toString(),
    outletId: m.outletId,
    name: m.name,
    description: m.description,
    category: m.category,
    imageUrl: m.imageUrl,
    pricePaise: m.pricePaise,
    isVeg: m.isVeg,
    isAvailable: m.isAvailable,
    dailyStockLimit: m.dailyStockLimit,
    prepTimeMins: m.prepTimeMins,
    version: m.version,
    ...(todayAvailable !== undefined ? { todayAvailable } : {}),
  };
}

export class MenuService {
  constructor(
    private readonly outlets: OutletRepository,
    private readonly menuItems: MenuItemRepository,
    private readonly inventory: InventoryRepository,
    private readonly events: CatalogEventsService,
  ) {}

  async create(input: CreateMenuItemRequest): Promise<MenuItemDto> {
    const outlet = await this.outlets.findById(input.outletId);
    if (!outlet) throw AppError.notFound('Outlet not found');
    const item = await this.menuItems.create({
      outletId: input.outletId,
      name: input.name,
      description: input.description,
      category: input.category,
      imageUrl: input.imageUrl,
      pricePaise: input.pricePaise,
      isVeg: input.isVeg,
      prepTimeMins: input.prepTimeMins,
      dailyStockLimit: input.dailyStockLimit,
    });
    return toMenuItemDto(item);
  }

  /** Server-authoritative outlet for ownership checks; never trusts a client-supplied outletId. */
  async getOwned(id: string): Promise<MenuItemRecord> {
    const item = await this.menuItems.findById(id);
    if (!item || item.isDeleted) throw AppError.notFound('Menu item not found');
    return item;
  }

  async update(id: string, patch: UpdateMenuItemRequest): Promise<MenuItemDto> {
    const updated = await this.menuItems.update(id, patch);
    if (!updated) throw AppError.notFound('Menu item not found');
    return toMenuItemDto(updated);
  }

  async softDelete(id: string): Promise<MenuItemDto> {
    const updated = await this.menuItems.softDelete(id);
    if (!updated) throw AppError.notFound('Menu item not found');
    return toMenuItemDto(updated);
  }

  /** Toggles availability and publishes `menu.availability_changed` only when the value changes. */
  async setAvailability(id: string, isAvailable: boolean): Promise<MenuItemDto> {
    const item = await this.getOwned(id);
    if (item.isAvailable === isAvailable) return toMenuItemDto(item);
    const updated = await this.menuItems.setAvailability(id, isAvailable);
    if (!updated) throw AppError.notFound('Menu item not found');
    await this.events.menuAvailabilityChanged(
      updated.outletId,
      updated._id.toString(),
      updated.isAvailable,
      updated.version,
    );
    return toMenuItemDto(updated);
  }

  /**
   * Adjust stock for one service date (defaults to today). Rejects a limit below what is already
   * held or allocated for that date (planning.md section 4).
   */
  async adjustStock(
    id: string,
    serviceDate: string | undefined,
    newLimit: number | null,
  ): Promise<MenuItemDto> {
    const date = serviceDate ?? todayServiceDate();
    if (!isValidServiceDateFormat(date)) throw AppError.validation('Invalid serviceDate');
    const item = await this.getOwned(id);
    for (let attempt = 0; attempt < 3; attempt++) {
      const { outcome, record } = await runInTransaction((session) =>
        this.inventory.adjustLimit(item.outletId, item._id.toString(), date, newLimit, session),
      );
      if (outcome === 'below_committed') {
        throw new AppError(
          'CONFLICT',
          'New stock limit is below what is already held or allocated',
          {
            reason: 'STOCK_BELOW_COMMITTED',
          },
        );
      }
      if (outcome === 'conflict') continue; // optimistic-concurrency miss: retry
      return toMenuItemDto(item, record?.available ?? newLimit);
    }
    throw new AppError('CONFLICT', 'Stock adjustment conflicted, please retry', {
      reason: 'STOCK_ADJUST_CONFLICT',
    });
  }

  async list(outletId: string, query: MenuQuery): Promise<{ items: MenuItemDto[]; total: number }> {
    const { items, total } = await this.menuItems.list(outletId, query);
    const serviceDate = query.serviceDate ?? todayServiceDate();
    const finiteIds = items.filter((i) => i.dailyStockLimit !== null).map((i) => i._id.toString());
    const rows =
      finiteIds.length > 0
        ? await this.inventory.findManyForDate(outletId, finiteIds, serviceDate)
        : [];
    const availableById = new Map(rows.map((r) => [r.menuItemId, r.available]));
    return {
      items: items.map((i) =>
        toMenuItemDto(
          i,
          i.dailyStockLimit === null
            ? null
            : (availableById.get(i._id.toString()) ?? i.dailyStockLimit),
        ),
      ),
      total,
    };
  }
}
