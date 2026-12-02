import { Schema, model, type Types } from 'mongoose';

/** One row per outlet/menu item/service date; only created for items with a finite stock cap. */
export interface InventoryRecord {
  _id: Types.ObjectId;
  outletId: string;
  menuItemId: string;
  serviceDate: string;
  limit: number | null;
  held: number;
  allocated: number;
  available: number | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const inventorySchema = new Schema<InventoryRecord>(
  {
    outletId: { type: String, required: true },
    menuItemId: { type: String, required: true },
    serviceDate: { type: String, required: true },
    limit: { type: Number, default: null, min: 0 },
    held: { type: Number, required: true, default: 0, min: 0 },
    allocated: { type: Number, required: true, default: 0, min: 0 },
    available: { type: Number, default: null, min: 0 },
    version: { type: Number, required: true, default: 1, min: 1 },
  },
  { timestamps: true, versionKey: false, autoIndex: false },
);

inventorySchema.index(
  { outletId: 1, menuItemId: 1, serviceDate: 1 },
  { unique: true, name: 'outlet_item_date_unique' },
);

export const InventoryModel = model<InventoryRecord>('Inventory', inventorySchema, 'inventory');
