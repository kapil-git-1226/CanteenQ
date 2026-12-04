import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/keys/access-public.pem',
  NODE_ENV: 'test',
};

describe('analytics-service env', () => {
  it('defaults PORT to 4007 and the dashboard window to 30 days', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(4007);
    expect(env.DEFAULT_RANGE_DAYS).toBe(30);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires MONGODB_URI', () => {
    expect(() => loadEnv({ ...base, MONGODB_URI: undefined })).toThrow(/MONGODB_URI/);
  });

  it('bounds the default window to the maximum range', () => {
    expect(() => loadEnv({ ...base, DEFAULT_RANGE_DAYS: '400' })).toThrow(/DEFAULT_RANGE_DAYS/);
  });
});
