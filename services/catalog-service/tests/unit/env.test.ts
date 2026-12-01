import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

describe('catalog-service env', () => {
  it('defaults PORT to 4002', () => {
    expect(
      loadEnv({
        MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
        RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
        NODE_ENV: 'test',
      }).PORT,
    ).toBe(4002);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() =>
      loadEnv({
        MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
        RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
        LOG_LEVEL: 'loud',
      }),
    ).toThrow(/LOG_LEVEL/);
  });

  it('requires MONGODB_URI', () => {
    expect(() => loadEnv({ RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq' })).toThrow(
      /MONGODB_URI/,
    );
  });
});
