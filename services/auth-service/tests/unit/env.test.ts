import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PRIVATE_KEY_PATH: '/k/priv.pem',
  JWT_PUBLIC_KEY_PATH: '/k/pub.pem',
  SERVICE_PUBLIC_KEYS_DIR: '/k/public',
};

describe('auth-service env', () => {
  it('applies the documented defaults', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.PORT).toBe(4001);
    expect(env.ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(env.REFRESH_TOKEN_TTL_DAYS).toBe(7);
    expect(env.REFRESH_REUSE_GRACE_SECONDS).toBe(10);
    expect(env.BCRYPT_COST).toBe(12);
    expect(env.ALLOWED_EMAIL_DOMAIN).toBeUndefined();
  });

  it('requires connection strings and key paths', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ ...base, JWT_PRIVATE_KEY_PATH: '' })).toThrow(/JWT_PRIVATE_KEY_PATH/);
  });

  it('bounds numeric settings', () => {
    expect(() => loadEnv({ ...base, ACCESS_TOKEN_TTL_SECONDS: '999999' })).toThrow(
      /ACCESS_TOKEN_TTL_SECONDS/,
    );
    expect(() => loadEnv({ ...base, BCRYPT_COST: '2' })).toThrow(/BCRYPT_COST/);
  });

  it('production requires bcrypt cost >= 12 and Secure cookies', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', BCRYPT_COST: '10' })).toThrow(
      /BCRYPT_COST/,
    );
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(
      /COOKIE_SECURE/,
    );
    expect(loadEnv({ ...base, NODE_ENV: 'production' }).BCRYPT_COST).toBe(12);
  });

  it('treats an empty ALLOWED_EMAIL_DOMAIN as unset and validates a real one', () => {
    expect(loadEnv({ ...base, ALLOWED_EMAIL_DOMAIN: '' }).ALLOWED_EMAIL_DOMAIN).toBeUndefined();
    expect(loadEnv({ ...base, ALLOWED_EMAIL_DOMAIN: 'College.edu' }).ALLOWED_EMAIL_DOMAIN).toBe(
      'college.edu',
    );
    expect(() => loadEnv({ ...base, ALLOWED_EMAIL_DOMAIN: 'not a domain' })).toThrow(
      /ALLOWED_EMAIL_DOMAIN/,
    );
  });
});
