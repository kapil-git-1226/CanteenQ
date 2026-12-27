/**
 * Client-side mirror of `@canteenq/contracts` catalog DTOs (the frontend does not import workspace
 * packages). The server stays the authority; these shapes only describe what it returns.
 */
export const CATEGORIES = [
  'Breakfast',
  'Lunch',
  'Dinner',
  'Snacks',
  'Beverages',
  'Main Course',
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Outlet {
  id: string;
  name: string;
  location: string;
  timezone: string;
  openTime: string;
  closeTime: string;
  active: boolean;
  configVersion: number;
}

export interface MenuItem {
  id: string;
  outletId: string;
  name: string;
  description: string;
  category: string;
  imageUrl: string | null;
  pricePaise: number;
  isVeg: boolean;
  isAvailable: boolean;
  dailyStockLimit: number | null;
  prepTimeMins: number;
  version: number;
  /** Remaining stock today. null/undefined means unlimited. */
  todayAvailable?: number | null;
}

export interface MenuFilters {
  category?: Category | undefined;
  veg?: boolean | undefined;
  q?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
}

export interface MenuPage {
  items: MenuItem[];
  total: number;
  page: number;
  limit: number;
}

/** Prices are integer paise on the wire; show whole rupees without a decimal part. */
export function formatPrice(paise: number): string {
  const rupees = paise / 100;
  return `₹${paise % 100 === 0 ? rupees.toFixed(0) : rupees.toFixed(2)}`;
}

export function isSoldOut(item: MenuItem): boolean {
  return item.todayAvailable === 0;
}

/** True when a customer can order the item: switched on and stock remains. */
export function isOrderable(item: MenuItem): boolean {
  return item.isAvailable && !isSoldOut(item);
}

/** Remaining stock worth warning about; unlimited and plentiful items return null. */
export function lowStockCount(item: MenuItem, threshold = 5): number | null {
  const left = item.todayAvailable;
  return typeof left === 'number' && left > 0 && left <= threshold ? left : null;
}
