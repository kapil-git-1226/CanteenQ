import { describe, expect, it } from 'vitest';
import {
  blockUserRequestSchema,
  createStaffRequestSchema,
  listUsersQuerySchema,
  loginRequestSchema,
  passwordSchema,
  registerRequestSchema,
} from '../src/index.js';

const validRegister = { name: 'Asha Rao', email: 'Asha@Example.com ', password: 'Sup3rSecret' };

describe('registerRequestSchema', () => {
  it('normalises the email to lowercase and trims it', () => {
    expect(registerRequestSchema.parse(validRegister).email).toBe('asha@example.com');
  });

  it('rejects a role field instead of ignoring it (no privilege escalation)', () => {
    expect(registerRequestSchema.safeParse({ ...validRegister, role: 'admin' }).success).toBe(
      false,
    );
  });

  it('rejects outletId, isBlocked and other unknown keys', () => {
    for (const extra of [{ outletId: 'main-canteen' }, { isBlocked: false }, { tokenVersion: 9 }]) {
      expect(registerRequestSchema.safeParse({ ...validRegister, ...extra }).success).toBe(false);
    }
  });

  it('validates phone and optional fields', () => {
    expect(registerRequestSchema.safeParse({ ...validRegister, phone: '12ab' }).success).toBe(
      false,
    );
    expect(
      registerRequestSchema.safeParse({
        ...validRegister,
        phone: '+919876543210',
        rollNo: '21CS001',
      }).success,
    ).toBe(true);
  });
});

describe('passwordSchema', () => {
  it('requires 8+ chars with a letter and a digit', () => {
    expect(passwordSchema.safeParse('short1').success).toBe(false);
    expect(passwordSchema.safeParse('allletters').success).toBe(false);
    expect(passwordSchema.safeParse('12345678').success).toBe(false);
    expect(passwordSchema.safeParse('letters123').success).toBe(true);
  });

  it('rejects passwords over 72 bytes (bcrypt limit), counting bytes not characters', () => {
    expect(passwordSchema.safeParse('a1' + 'x'.repeat(70)).success).toBe(true);
    expect(passwordSchema.safeParse('a1' + 'x'.repeat(71)).success).toBe(false);
    expect(passwordSchema.safeParse('a1' + 'é'.repeat(36)).success).toBe(false);
  });
});

describe('other request schemas', () => {
  it('login is strict', () => {
    expect(
      loginRequestSchema.safeParse({ email: 'a@b.co', password: 'x', role: 'admin' }).success,
    ).toBe(false);
  });

  it('staff creation requires a well-formed outlet id', () => {
    const base = { name: 'Kitchen One', email: 'k@b.co', password: 'Passw0rdX' };
    expect(createStaffRequestSchema.safeParse({ ...base, outletId: 'main-canteen' }).success).toBe(
      true,
    );
    expect(createStaffRequestSchema.safeParse({ ...base, outletId: '../etc' }).success).toBe(false);
    expect(createStaffRequestSchema.safeParse(base).success).toBe(false);
  });

  it('block request needs a boolean', () => {
    expect(blockUserRequestSchema.safeParse({ blocked: 'yes' }).success).toBe(false);
    expect(blockUserRequestSchema.safeParse({ blocked: true }).success).toBe(true);
  });

  it('list query defaults to page 1, limit 20 and caps limit at 100', () => {
    expect(listUsersQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(listUsersQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ role: 'owner' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ $where: '1' }).success).toBe(false);
  });
});
