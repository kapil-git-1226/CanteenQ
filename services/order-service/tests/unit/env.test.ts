import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/k/pub.pem',
  SERVICE_PRIVATE_KEY_PATH: '/k/private.pem',
  SLOT_URL: 'http://slot-service:4003',
  PICKUP_CODE_SECRET: 'x'.repeat(32),
};

describe('order-service env', () => {
  it('defaults PORT to 4004 and applies the documented saga defaults', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.PORT).toBe(4004);
    expect(env.CHECKOUT_DEADLINE_MS).toBe(600_000);
    expect(env.CHECKOUT_MIN_REMAINING_MS).toBe(60_000);
    expect(env.SAGA_STEP_TIMEOUT_MS).toBe(15_000);
    expect(env.SAGA_MAX_ATTEMPTS).toBe(8);
  });

  it('defaults the backlog admission and stale-saga limits', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.OUTBOX_MAX_PENDING).toBe(2_000);
    expect(env.OUTBOX_MAX_AGE_MS).toBe(120_000);
    expect(env.SAGA_STALE_MS).toBe(900_000);
    expect(() => loadEnv({ ...base, OUTBOX_MAX_PENDING: '0' })).toThrow(/OUTBOX_MAX_PENDING/);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires the database, broker, keys, slot URL and a strong pickup secret', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ ...base, SLOT_URL: 'nope' })).toThrow(/SLOT_URL/);
    expect(() => loadEnv({ ...base, PICKUP_CODE_SECRET: 'short' })).toThrow(/PICKUP_CODE_SECRET/);
    expect(() => loadEnv({ ...base, SERVICE_PRIVATE_KEY_PATH: '' })).toThrow(
      /SERVICE_PRIVATE_KEY_PATH/,
    );
  });
});
