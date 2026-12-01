import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

describe('notification-service env', () => {
  it('defaults PORT to 4006', () => {
    expect(
      loadEnv({ RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq', NODE_ENV: 'test' }).PORT,
    ).toBe(4006);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() =>
      loadEnv({ RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq', LOG_LEVEL: 'loud' }),
    ).toThrow(/LOG_LEVEL/);
  });

  it('requires RABBITMQ_URL', () => {
    expect(() => loadEnv({})).toThrow(/RABBITMQ_URL/);
  });
});
