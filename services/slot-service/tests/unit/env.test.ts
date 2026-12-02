import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/k/pub.pem',
  SERVICE_PUBLIC_KEYS_DIR: '/k/public',
  SERVICE_PRIVATE_KEY_PATH: '/k/private.pem',
  CATALOG_URL: 'http://catalog-service:4002',
};

describe('slot-service env', () => {
  it('defaults PORT to 4003 and applies documented defaults', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.PORT).toBe(4003);
    expect(env.RESERVATION_EXPIRY_INTERVAL_MS).toBe(2_000);
    expect(env.SLOT_GENERATION_DAYS).toBe(2);
    expect(env.SLOT_GENERATION_INTERVAL_MS).toBe(900_000);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires the database, broker, key paths and catalog URL', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ ...base, SERVICE_PRIVATE_KEY_PATH: '' })).toThrow(
      /SERVICE_PRIVATE_KEY_PATH/,
    );
    expect(() => loadEnv({ ...base, CATALOG_URL: 'not-a-url' })).toThrow(/CATALOG_URL/);
  });

  it('keeps generation within 1 to 7 days', () => {
    expect(() => loadEnv({ ...base, SLOT_GENERATION_DAYS: '0' })).toThrow(/SLOT_GENERATION_DAYS/);
    expect(() => loadEnv({ ...base, SLOT_GENERATION_DAYS: '8' })).toThrow(/SLOT_GENERATION_DAYS/);
  });
});
