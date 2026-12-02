import { describe, expect, it } from 'vitest';
import {
  availabilityPatchRequestSchema,
  createMenuItemRequestSchema,
  createOutletRequestSchema,
  menuQuerySchema,
  stockPatchRequestSchema,
  updateMenuItemRequestSchema,
  updateOutletRequestSchema,
} from '../src/index.js';

const validOutlet = {
  outletId: 'main-canteen',
  name: 'Main Canteen',
  location: 'Block A',
  openTime: '08:00',
  closeTime: '20:00',
};

describe('createOutletRequestSchema', () => {
  it('accepts a valid outlet and defaults the timezone', () => {
    const r = createOutletRequestSchema.parse(validOutlet);
    expect(r.timezone).toBe('Asia/Kolkata');
  });

  it('rejects a malformed outlet id, time, or unknown field', () => {
    expect(createOutletRequestSchema.safeParse({ ...validOutlet, outletId: '../x' }).success).toBe(
      false,
    );
    expect(createOutletRequestSchema.safeParse({ ...validOutlet, openTime: '25:00' }).success).toBe(
      false,
    );
    expect(createOutletRequestSchema.safeParse({ ...validOutlet, active: true }).success).toBe(
      false,
    );
  });
});

describe('updateOutletRequestSchema', () => {
  it('requires at least one field', () => {
    expect(updateOutletRequestSchema.safeParse({}).success).toBe(false);
    expect(updateOutletRequestSchema.safeParse({ active: false }).success).toBe(true);
  });
});

const validItem = {
  outletId: 'main-canteen',
  name: 'Masala Dosa',
  category: 'Breakfast',
  pricePaise: 6000,
  isVeg: true,
  prepTimeMins: 10,
};

describe('createMenuItemRequestSchema', () => {
  it('accepts a valid item and defaults description', () => {
    expect(createMenuItemRequestSchema.parse(validItem).description).toBe('');
  });

  it('rejects an unknown category and a negative price', () => {
    expect(
      createMenuItemRequestSchema.safeParse({ ...validItem, category: 'Dessert' }).success,
    ).toBe(false);
    expect(createMenuItemRequestSchema.safeParse({ ...validItem, pricePaise: -1 }).success).toBe(
      false,
    );
  });

  it('accepts a null dailyStockLimit (unlimited) and rejects a negative one', () => {
    expect(
      createMenuItemRequestSchema.safeParse({ ...validItem, dailyStockLimit: null }).success,
    ).toBe(true);
    expect(
      createMenuItemRequestSchema.safeParse({ ...validItem, dailyStockLimit: -5 }).success,
    ).toBe(false);
  });

  it('treats an empty imageUrl as clearing it, and rejects a non-URL', () => {
    expect(createMenuItemRequestSchema.parse({ ...validItem, imageUrl: '' }).imageUrl).toBe('');
    expect(
      createMenuItemRequestSchema.safeParse({ ...validItem, imageUrl: 'not a url' }).success,
    ).toBe(false);
  });
});

describe('updateMenuItemRequestSchema', () => {
  it('requires at least one field and rejects unknown keys', () => {
    expect(updateMenuItemRequestSchema.safeParse({}).success).toBe(false);
    expect(updateMenuItemRequestSchema.safeParse({ outletId: 'x' }).success).toBe(false);
    expect(updateMenuItemRequestSchema.safeParse({ pricePaise: 100 }).success).toBe(true);
  });
});

describe('availabilityPatchRequestSchema and stockPatchRequestSchema', () => {
  it('availability needs a boolean', () => {
    expect(availabilityPatchRequestSchema.safeParse({ isAvailable: 'yes' }).success).toBe(false);
    expect(availabilityPatchRequestSchema.safeParse({ isAvailable: true }).success).toBe(true);
  });

  it('stock accepts an optional serviceDate and a nullable newLimit', () => {
    expect(stockPatchRequestSchema.parse({ newLimit: 10 })).toEqual({ newLimit: 10 });
    expect(stockPatchRequestSchema.safeParse({ newLimit: null }).success).toBe(true);
    expect(
      stockPatchRequestSchema.safeParse({ serviceDate: '2026-1-1', newLimit: 1 }).success,
    ).toBe(false);
  });
});

describe('menuQuerySchema', () => {
  it('defaults page and limit, and coerces veg to boolean', () => {
    expect(menuQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(menuQuerySchema.parse({ veg: 'true' }).veg).toBe(true);
  });

  it('rejects an unbounded limit and a NoSQL-injection-looking query key', () => {
    expect(menuQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(menuQuerySchema.safeParse({ $where: '1' }).success).toBe(false);
  });
});
