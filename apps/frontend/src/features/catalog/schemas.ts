import { z } from 'zod';
import type { MenuItem } from './types';
import { CATEGORIES } from './types';
import type { MenuItemInput } from './api';

/** Server limits (see `@canteenq/contracts` catalog schemas). */
const MAX_PRICE_PAISE = 100_000_00;
const MAX_STOCK = 10_000;
const MAX_PREP_MINS = 180;

/** Convert a validated rupee string ("80", "79.5", "79.50") to integer paise without float math. */
export function toPaise(price: string): number {
  const [rupees = '0', fraction = ''] = price.trim().split('.');
  return Number(rupees) * 100 + Number(`${fraction}00`.slice(0, 2));
}

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Form fields are strings so an empty stock box can mean "unlimited". */
export const itemFormSchema = z.object({
  name: z.string().trim().min(2, 'Enter at least 2 characters').max(120, 'Keep it under 120'),
  description: z.string().trim().max(500, 'Keep it under 500 characters'),
  category: z.enum(CATEGORIES, { error: 'Choose a category' }),
  price: z
    .string()
    .trim()
    .regex(/^\d{1,6}(\.\d{1,2})?$/, 'Enter a price like 80 or 79.50')
    .refine((v) => toPaise(v) <= MAX_PRICE_PAISE, 'Price is too high'),
  isVeg: z.boolean(),
  prepTimeMins: z
    .string()
    .trim()
    .regex(/^\d{1,3}$/, 'Enter whole minutes')
    .refine((v) => Number(v) <= MAX_PREP_MINS, `At most ${MAX_PREP_MINS} minutes`),
  dailyStockLimit: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || (/^\d{1,5}$/.test(v) && Number(v) <= MAX_STOCK),
      `Whole number up to ${MAX_STOCK}, or leave empty for unlimited`,
    ),
  imageUrl: z
    .string()
    .trim()
    .refine(
      (v) => v === '' || isHttpUrl(v) || /^\/menu-photos\/[a-z0-9-]+\.webp$/.test(v),
      'Enter a valid http(s) link, or leave empty',
    ),
});
export type ItemFormValues = z.infer<typeof itemFormSchema>;

export const EMPTY_ITEM_FORM: ItemFormValues = {
  name: '',
  description: '',
  category: 'Main Course',
  price: '',
  isVeg: true,
  prepTimeMins: '10',
  dailyStockLimit: '',
  imageUrl: '',
};

export function formValuesFromItem(item: MenuItem): ItemFormValues {
  const rupees = item.pricePaise / 100;
  return {
    name: item.name,
    description: item.description,
    category: (CATEGORIES as readonly string[]).includes(item.category)
      ? (item.category as ItemFormValues['category'])
      : 'Main Course',
    price: item.pricePaise % 100 === 0 ? String(rupees) : rupees.toFixed(2),
    isVeg: item.isVeg,
    prepTimeMins: String(item.prepTimeMins),
    dailyStockLimit: item.dailyStockLimit === null ? '' : String(item.dailyStockLimit),
    imageUrl: item.imageUrl ?? '',
  };
}

export function toItemInput(values: ItemFormValues): MenuItemInput {
  return {
    name: values.name,
    description: values.description,
    category: values.category,
    imageUrl: values.imageUrl,
    pricePaise: toPaise(values.price),
    isVeg: values.isVeg,
    prepTimeMins: Number(values.prepTimeMins),
    dailyStockLimit: values.dailyStockLimit === '' ? null : Number(values.dailyStockLimit),
  };
}

/** Stock box for staff: whole number, or empty for unlimited. */
export function parseStockInput(raw: string): { ok: true; value: number | null } | { ok: false } {
  const v = raw.trim();
  if (v === '') return { ok: true, value: null };
  if (!/^\d{1,5}$/.test(v) || Number(v) > MAX_STOCK) return { ok: false };
  return { ok: true, value: Number(v) };
}
