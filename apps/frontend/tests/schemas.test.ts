import { describe, expect, it } from 'vitest';
import { loginSchema, registerSchema } from '../src/features/auth/schemas';

const valid = {
  name: 'Asha Rao',
  email: ' Asha@Example.com ',
  password: 'Sup3rSecret',
  confirmPassword: 'Sup3rSecret',
};

describe('registerSchema', () => {
  it('accepts valid input and trims the email', () => {
    expect(registerSchema.parse(valid).email).toBe('Asha@Example.com');
  });

  it('enforces the same password rules as the server', () => {
    const bad = (password: string) =>
      registerSchema.safeParse({ ...valid, password, confirmPassword: password }).success;
    expect(bad('short1')).toBe(false);
    expect(bad('allletters')).toBe(false);
    expect(bad('12345678')).toBe(false);
    expect(bad('a1' + 'x'.repeat(71))).toBe(false);
    expect(bad('letters123')).toBe(true);
  });

  it('requires matching confirmation and reports it on the confirm field', () => {
    const r = registerSchema.safeParse({ ...valid, confirmPassword: 'Different1' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['confirmPassword']);
  });

  it('rejects an invalid email and a too-short name', () => {
    expect(registerSchema.safeParse({ ...valid, email: 'nope' }).success).toBe(false);
    expect(registerSchema.safeParse({ ...valid, name: 'A' }).success).toBe(false);
  });
});

describe('loginSchema', () => {
  it('requires both fields', () => {
    expect(loginSchema.safeParse({ email: '', password: '' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@b.co', password: 'x' }).success).toBe(true);
  });
});
