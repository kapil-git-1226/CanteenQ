import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

const keys = { JWT_PUBLIC_KEY_PATH: '/k/pub.pem', SERVICE_PRIVATE_KEY_PATH: '/k/priv.pem' };

describe('api-gateway env', () => {
  it('defaults PORT to 4000 and applies safe rate-limit defaults', () => {
    const env = loadEnv({ ...keys, NODE_ENV: 'test' });
    expect(env.PORT).toBe(4000);
    expect(env.RATE_LIMIT_AUTH_LIMIT).toBe(20);
    expect(env.RATE_LIMIT_GENERAL_LIMIT).toBe(300);
    expect(env.TRUST_PROXY).toBeUndefined();
  });

  it('treats empty service URLs as not enabled', () => {
    const env = loadEnv({ ...keys, PAYMENT_URL: '', AUTH_URL: 'http://auth-service:4001' });
    expect(env.PAYMENT_URL).toBeUndefined();
    expect(env.AUTH_URL).toBe('http://auth-service:4001');
  });

  it('requires key paths', () => {
    expect(() => loadEnv({})).toThrow(/JWT_PUBLIC_KEY_PATH/);
  });

  it('rejects an invalid LOG_LEVEL and a malformed URL', () => {
    expect(() => loadEnv({ ...keys, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
    expect(() => loadEnv({ ...keys, AUTH_URL: 'not a url' })).toThrow(/AUTH_URL/);
  });

  it('parses TRUST_PROXY', () => {
    expect(loadEnv({ ...keys, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(loadEnv({ ...keys, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(loadEnv({ ...keys, TRUST_PROXY: 'false' }).TRUST_PROXY).toBeUndefined();
  });
});
