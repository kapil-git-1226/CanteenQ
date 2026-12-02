import type { Category, MenuQuery } from '@canteenq/contracts';
import { Types, type ClientSession } from 'mongoose';
import { MenuItemModel, type MenuItemRecord } from '../models/menu-item.model.js';

export interface NewMenuItem {
  outletId: string;
  name: string;
  description: string;
  category: Category;
  imageUrl: string | undefined;
  pricePaise: number;
  isVeg: boolean;
  prepTimeMins: number;
  dailyStockLimit: number | null | undefined;
}

const isObjectId = (id: string) => /^[0-9a-f]{24}$/i.test(id);

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class MenuItemRepository {
  async create(data: NewMenuItem): Promise<MenuItemRecord> {
    const doc = await MenuItemModel.create({
      outletId: data.outletId,
      name: data.name,
      description: data.description,
      category: data.category,
      imageUrl: data.imageUrl ?? null,
      pricePaise: data.pricePaise,
      isVeg: data.isVeg,
      isAvailable: true,
      isDeleted: false,
      prepTimeMins: data.prepTimeMins,
      dailyStockLimit: data.dailyStockLimit ?? null,
    });
    return doc.toObject();
  }

  findById(id: string, session?: ClientSession): Promise<MenuItemRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return MenuItemModel.findById(new Types.ObjectId(id))
      .session(session ?? null)
      .lean<MenuItemRecord>()
      .exec();
  }

  /** Preserves input order via `$in` + a post-fetch map, never silently drops a missing ID. */
  async findManyByIds(ids: string[], session?: ClientSession): Promise<MenuItemRecord[]> {
    const validIds = ids.filter(isObjectId).map((id) => new Types.ObjectId(id));
    if (validIds.length === 0) return [];
    return MenuItemModel.find({ _id: { $in: validIds } })
      .session(session ?? null)
      .lean<MenuItemRecord[]>()
      .exec();
  }

  async list(
    outletId: string,
    query: MenuQuery,
  ): Promise<{ items: MenuItemRecord[]; total: number }> {
    const filter: Record<string, unknown> = { outletId, isDeleted: false };
    if (query.category) filter['category'] = query.category;
    if (query.veg !== undefined) filter['isVeg'] = query.veg;
    if (query.q) filter['name'] = new RegExp(escapeRegex(query.q), 'i');
    const [items, total] = await Promise.all([
      MenuItemModel.find(filter)
        .sort({ createdAt: 1, _id: 1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean<MenuItemRecord[]>()
        .exec(),
      MenuItemModel.countDocuments(filter).exec(),
    ]);
    return { items, total };
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        MenuItemRecord,
        | 'name'
        | 'description'
        | 'category'
        | 'imageUrl'
        | 'pricePaise'
        | 'isVeg'
        | 'prepTimeMins'
        | 'dailyStockLimit'
      >
    >,
  ): Promise<MenuItemRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return MenuItemModel.findByIdAndUpdate(
      id,
      { $set: patch, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<MenuItemRecord>()
      .exec();
  }

  softDelete(id: string): Promise<MenuItemRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return MenuItemModel.findByIdAndUpdate(
      id,
      { $set: { isDeleted: true, isAvailable: false }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<MenuItemRecord>()
      .exec();
  }

  setAvailability(id: string, isAvailable: boolean): Promise<MenuItemRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return MenuItemModel.findByIdAndUpdate(
      id,
      { $set: { isAvailable }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<MenuItemRecord>()
      .exec();
  }

  setDailyStockLimit(id: string, dailyStockLimit: number | null): Promise<MenuItemRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return MenuItemModel.findByIdAndUpdate(
      id,
      { $set: { dailyStockLimit }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    )
      .lean<MenuItemRecord>()
      .exec();
  }
}
