import { z } from 'zod';
import { outletIdSchema } from './auth.js';

export const CATEGORIES = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Snacks',
  'Beverages',
  'Main Course',
] as const;
export const categorySchema = z.enum(CATEGORIES);
export type Category = z.infer<typeof categorySchema>;

export const serviceDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'serviceDate must be YYYY-MM-DD');

const timeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected 24h HH:MM time');
const outletNameSchema = z.string().trim().min(2).max(120);
const locationSchema = z.string().trim().min(2).max(200);

export const outletDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  location: z.string(),
  timezone: z.string(),
  openTime: z.string(),
  closeTime: z.string(),
  active: z.boolean(),
  configVersion: z.number().int().nonnegative(),
});
export type OutletDto = z.infer<typeof outletDtoSchema>;

export const createOutletRequestSchema = z.strictObject({
  outletId: outletIdSchema,
  name: outletNameSchema,
  location: locationSchema,
  timezone: z.string().trim().min(1).max(64).default('Asia/Kolkata'),
  openTime: timeOfDaySchema,
  closeTime: timeOfDaySchema,
});
export type CreateOutletRequest = z.infer<typeof createOutletRequestSchema>;

export const updateOutletRequestSchema = z
  .strictObject({
    name: outletNameSchema.optional(),
    location: locationSchema.optional(),
    openTime: timeOfDaySchema.optional(),
    closeTime: timeOfDaySchema.optional(),
    active: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateOutletRequest = z.infer<typeof updateOutletRequestSchema>;

const menuItemNameSchema = z.string().trim().min(2).max(120);
const descriptionSchema = z.string().trim().max(500);
/** Empty string clears the image; omitted leaves it unchanged (update) or unset (create). */
const imageUrlInputSchema = z
  .union([z.literal(''), z.url(), z.string().regex(/^\/menu-photos\/[a-z0-9-]+\.webp$/)])
  .optional();
const pricePaiseSchema = z.number().int().min(0).max(100_000_00);
const prepTimeMinsSchema = z.number().int().min(0).max(180);
const dailyStockLimitSchema = z.number().int().min(0).max(10_000).nullable();

export const menuItemDtoSchema = z.object({
  id: z.string(),
  outletId: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  imageUrl: z.string().nullable(),
  pricePaise: z.number().int().nonnegative(),
  isVeg: z.boolean(),
  isAvailable: z.boolean(),
  dailyStockLimit: z.number().int().nonnegative().nullable(),
  prepTimeMins: z.number().int().nonnegative(),
  version: z.number().int().nonnegative(),
  /** Present only when a serviceDate context is known; null means unlimited stock that day. */
  todayAvailable: z.number().int().nonnegative().nullable().optional(),
});
export type MenuItemDto = z.infer<typeof menuItemDtoSchema>;

export const createMenuItemRequestSchema = z.strictObject({
  outletId: outletIdSchema,
  name: menuItemNameSchema,
  description: descriptionSchema.default(''),
  category: categorySchema,
  imageUrl: imageUrlInputSchema,
  pricePaise: pricePaiseSchema,
  isVeg: z.boolean(),
  prepTimeMins: prepTimeMinsSchema,
  dailyStockLimit: dailyStockLimitSchema.optional(),
});
export type CreateMenuItemRequest = z.infer<typeof createMenuItemRequestSchema>;

export const updateMenuItemRequestSchema = z
  .strictObject({
    name: menuItemNameSchema.optional(),
    description: descriptionSchema.optional(),
    category: categorySchema.optional(),
    imageUrl: imageUrlInputSchema,
    pricePaise: pricePaiseSchema.optional(),
    isVeg: z.boolean().optional(),
    prepTimeMins: prepTimeMinsSchema.optional(),
    dailyStockLimit: dailyStockLimitSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'at least one field is required');
export type UpdateMenuItemRequest = z.infer<typeof updateMenuItemRequestSchema>;

export const availabilityPatchRequestSchema = z.strictObject({ isAvailable: z.boolean() });
export type AvailabilityPatchRequest = z.infer<typeof availabilityPatchRequestSchema>;

export const stockPatchRequestSchema = z.strictObject({
  serviceDate: serviceDateSchema.optional(),
  newLimit: dailyStockLimitSchema,
});
export type StockPatchRequest = z.infer<typeof stockPatchRequestSchema>;

export const menuQuerySchema = z.strictObject({
  category: categorySchema.optional(),
  veg: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  q: z.string().trim().min(1).max(64).optional(),
  serviceDate: serviceDateSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type MenuQuery = z.infer<typeof menuQuerySchema>;

export const outletListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const inventorySnapshotDtoSchema = z.object({
  outletId: z.string(),
  menuItemId: z.string(),
  serviceDate: z.string(),
  limit: z.number().int().nonnegative().nullable(),
  held: z.number().int().nonnegative(),
  allocated: z.number().int().nonnegative(),
  available: z.number().int().nonnegative().nullable(),
});
export type InventorySnapshotDto = z.infer<typeof inventorySnapshotDtoSchema>;

export const reservationSnapshotDtoSchema = z.object({
  orderId: z.string(),
  reservationId: z.string(),
  outletId: z.string(),
  serviceDate: z.string(),
  items: z.array(
    z.object({
      menuItemId: z.string(),
      name: z.string(),
      pricePaise: z.number().int().nonnegative(),
      qty: z.number().int().positive(),
    }),
  ),
  totalPaise: z.number().int().nonnegative(),
  state: z.enum(['HELD', 'CONFIRMED', 'RELEASED', 'EXPIRED']),
  expiresAt: z.string().nullable(),
});
export type ReservationSnapshotDto = z.infer<typeof reservationSnapshotDtoSchema>;
