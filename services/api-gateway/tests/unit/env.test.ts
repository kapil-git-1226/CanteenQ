import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../src/config/env.js';

describe('api-gateway env', () => {
  it('defaults PORT to 4000', () => {
    expect(loadEnv({ NODE_ENV: 'test' }).PORT).toBe(4000);
  });

  it('rejects an invalid LOG_LEVEL', () => {
    expect(() => loadEnv({ LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });
});
