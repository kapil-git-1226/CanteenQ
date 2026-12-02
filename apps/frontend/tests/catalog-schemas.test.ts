import { describe, expect, it } from 'vitest';
import {
  EMPTY_ITEM_FORM,
  formValuesFromItem,
  itemFormSchema,
  parseStockInput,
  toItemInput,
  toPaise,
} from '../src/features/catalog/schemas';
import {
  formatPrice,
  isOrderable,
  lowStockCount,
  type MenuItem,
} from '../src/features/catalog/types';

const item = (over: Partial<MenuItem> = {}): MenuItem => ({
  id: 'a'.repeat(24),
  outletId: 'main-canteen',
  name: 'Masala Dosa',
  description: 'Crisp',
  category: 'Breakfast',
  imageUrl: null,
  pricePaise: 8000,
  isVeg: true,
  isAvailable: true,
  dailyStockLimit: 20,
  prepTimeMins: 10,
  version: 1,
  todayAvailable: 20,
  ...over,
});

describe('money', () => {
  it('formats paise as rupees, hiding a zero fraction', () => {
    expect(formatPrice(8000)).toBe('₹80');
    expect(formatPrice(7950)).toBe('₹79.50');
    expect(formatPrice(5)).toBe('₹0.05');
  });

  it('converts rupee strings to integer paise without float error', () => {
    expect(toPaise('80')).toBe(8000);
    expect(toPaise('79.5')).toBe(7950);
    expect(toPaise('79.50')).toBe(7950);
    expect(toPaise('0.07')).toBe(7);
    expect(toPaise('19.99')).toBe(1999);
  });
});

describe('item form schema', () => {
  const valid = { ...EMPTY_ITEM_FORM, name: 'Masala Dosa', price: '80' };

  it('accepts a complete item and treats empty stock as unlimited', () => {
    const parsed = itemFormSchema.safeParse(valid);
    expect(parsed.success).toBe(true);
    expect(toItemInput(valid)).toMatchObject({
      pricePaise: 8000,
      dailyStockLimit: null,
      imageUrl: '',
      prepTimeMins: 10,
    });
  });

  it.each([
    ['name too short', { name: 'x' }],
    ['non-numeric price', { price: 'abc' }],
    ['three decimals', { price: '1.234' }],
    ['price above the server cap', { price: '100001' }],
    ['prep time above 180', { prepTimeMins: '181' }],
    ['negative stock', { dailyStockLimit: '-1' }],
    ['stock above the cap', { dailyStockLimit: '10001' }],
    ['non-http image', { imageUrl: 'javascript:alert(1)' }],
    ['not a url', { imageUrl: 'pizza' }],
  ])('rejects %s', (_label, over) => {
    expect(itemFormSchema.safeParse({ ...valid, ...over }).success).toBe(false);
  });

  it('accepts the highest allowed price', () => {
    expect(itemFormSchema.safeParse({ ...valid, price: '100000' }).success).toBe(true);
  });

  it('round-trips an existing item through the form', () => {
    const values = formValuesFromItem(item({ pricePaise: 7950, dailyStockLimit: null }));
    expect(values.price).toBe('79.50');
    expect(values.dailyStockLimit).toBe('');
    expect(toItemInput(values)).toMatchObject({ pricePaise: 7950, dailyStockLimit: null });
  });
});

describe('stock input', () => {
  it('parses whole numbers and empty as unlimited', () => {
    expect(parseStockInput('15')).toEqual({ ok: true, value: 15 });
    expect(parseStockInput('0')).toEqual({ ok: true, value: 0 });
    expect(parseStockInput('  ')).toEqual({ ok: true, value: null });
  });

  it('rejects everything else', () => {
    for (const bad of ['abc', '-3', '1.5', '10001', '1e3']) {
      expect(parseStockInput(bad)).toEqual({ ok: false });
    }
  });
});

describe('availability rules', () => {
  it('is orderable only when switched on and in stock', () => {
    expect(isOrderable(item())).toBe(true);
    expect(isOrderable(item({ isAvailable: false }))).toBe(false);
    expect(isOrderable(item({ todayAvailable: 0 }))).toBe(false);
    expect(isOrderable(item({ dailyStockLimit: null, todayAvailable: null }))).toBe(true);
  });

  it('warns only for low, non-zero stock', () => {
    expect(lowStockCount(item({ todayAvailable: 3 }))).toBe(3);
    expect(lowStockCount(item({ todayAvailable: 0 }))).toBeNull();
    expect(lowStockCount(item({ todayAvailable: 6 }))).toBeNull();
    expect(lowStockCount(item({ todayAvailable: null }))).toBeNull();
  });
});
