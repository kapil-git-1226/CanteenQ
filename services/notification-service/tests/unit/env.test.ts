import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/k/access-public.pem',
  SERVICE_PRIVATE_KEY_PATH: '/k/private.pem',
  ORDER_URL: 'http://order-service:4004',
  NODE_ENV: 'test',
};

describe('notification-service env', () => {
  it('defaults PORT to 4006 and the client origin to the Vite dev server', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(4006);
    expect(env.CLIENT_ORIGIN).toBe('http://localhost:5173');
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires the broker, the token key, its own key and the order service URL', () => {
    expect(() => loadEnv({})).toThrow(/RABBITMQ_URL/);
    expect(() => loadEnv({ ...base, JWT_PUBLIC_KEY_PATH: '' })).toThrow(/JWT_PUBLIC_KEY_PATH/);
    expect(() => loadEnv({ ...base, ORDER_URL: 'nope' })).toThrow(/ORDER_URL/);
  });
});
