import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/k/pub.pem',
  SERVICE_PUBLIC_KEYS_DIR: '/k/public',
};

describe('catalog-service env', () => {
  it('defaults PORT to 4002 and applies documented defaults', () => {
    const env = loadEnv({ ...base, NODE_ENV: 'test' });
    expect(env.PORT).toBe(4002);
    expect(env.RESERVATION_EXPIRY_INTERVAL_MS).toBe(2_000);
    expect(env.RESERVATION_EXPIRY_BATCH_SIZE).toBe(50);
    expect(env.OUTBOX_RELAY_INTERVAL_MS).toBe(500);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires MONGODB_URI, RABBITMQ_URL and the key paths', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ ...base, JWT_PUBLIC_KEY_PATH: '' })).toThrow(/JWT_PUBLIC_KEY_PATH/);
  });
});
