import type { Category } from '@canteenq/contracts';
import { Schema, model, type Types } from 'mongoose';

export interface MenuItemRecord {
  _id: Types.ObjectId;
  outletId: string;
  name: string;
  description: string;
  category: Category;
  imageUrl: string | null;
  pricePaise: number;
  isVeg: boolean;
  isAvailable: boolean;
  isDeleted: boolean;
  /** Default daily cap used to materialize new Inventory rows; null means unlimited stock. */
  dailyStockLimit: number | null;
  prepTimeMins: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const menuItemSchema = new Schema<MenuItemRecord>(
  {
    outletId: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    category: { type: String, required: true },
    imageUrl: { type: String, default: null },
    pricePaise: { type: Number, required: true, min: 0 },
    isVeg: { type: Boolean, required: true },
    isAvailable: { type: Boolean, required: true, default: true },
    isDeleted: { type: Boolean, required: true, default: false },
    dailyStockLimit: { type: Number, default: null, min: 0 },
    prepTimeMins: { type: Number, required: true, min: 0 },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

menuItemSchema.index({ outletId: 1, category: 1, isDeleted: 1 }, { name: 'outlet_category' });
menuItemSchema.index(
  { outletId: 1, isAvailable: 1, isDeleted: 1 },
  { name: 'outlet_availability' },
);
menuItemSchema.index({ createdAt: 1, _id: 1 }, { name: 'created_stable_sort' });

export const MenuItemModel = model<MenuItemRecord>('MenuItem', menuItemSchema, 'menuItems');
