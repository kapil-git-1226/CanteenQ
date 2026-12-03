import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const base = {
  MONGODB_URI: 'mongodb://u:p@mongodb:27017/db?replicaSet=rs0',
  RABBITMQ_URL: 'amqp://u:p@rabbitmq:5672/canteenq',
  JWT_PUBLIC_KEY_PATH: '/keys/access-public.pem',
  SERVICE_PRIVATE_KEY_PATH: '/keys/service.pem',
  ORDER_URL: 'http://order-service:4004',
  PAYMENT_WEBHOOK_SECRET: 'x'.repeat(32),
  NODE_ENV: 'test',
};

describe('payment-service env', () => {
  it('defaults PORT to 4005 and the provider to mock', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(4005);
    expect(env.PAYMENT_PROVIDER).toBe('mock');
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ ...base, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('requires MONGODB_URI', () => {
    expect(() => loadEnv({ ...base, MONGODB_URI: undefined })).toThrow(/MONGODB_URI/);
  });

  it('requires a webhook secret of reasonable length', () => {
    expect(() => loadEnv({ ...base, PAYMENT_WEBHOOK_SECRET: 'short' })).toThrow(
      /PAYMENT_WEBHOOK_SECRET/,
    );
  });

  it('razorpay needs keys, and only test keys are accepted', () => {
    expect(() => loadEnv({ ...base, PAYMENT_PROVIDER: 'razorpay' })).toThrow(/RAZORPAY_KEY_ID/);
    expect(() =>
      loadEnv({
        ...base,
        PAYMENT_PROVIDER: 'razorpay',
        RAZORPAY_KEY_ID: 'rzp_live_abc',
        RAZORPAY_KEY_SECRET: 'secret',
      }),
    ).toThrow(/rzp_test_/);
    expect(
      loadEnv({
        ...base,
        PAYMENT_PROVIDER: 'razorpay',
        RAZORPAY_KEY_ID: 'rzp_test_abc',
        RAZORPAY_KEY_SECRET: 'secret',
      }).PAYMENT_PROVIDER,
    ).toBe('razorpay');
  });
});
