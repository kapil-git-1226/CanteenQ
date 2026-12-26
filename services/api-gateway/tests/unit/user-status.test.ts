import { generateKeyPairSync } from 'node:crypto';
import { importPrivateKey } from '@canteenq/http-common';
import { describe, expect, it, vi } from 'vitest';
import { AccountBreaker } from '../../src/services/account-breaker.js';
import { UserStatusClient } from '../../src/services/user-status.js';

describe('account lookup circuit breaker', () => {
  it('fails fast while open and allows one concurrent recovery probe', async () => {
    let now = 0;
    const breaker = new AccountBreaker(() => now);
    const fail = vi.fn(async () => {
      throw new Error('unavailable');
    });
    for (let i = 0; i < 3; i++) await expect(breaker.run(fail)).rejects.toThrow('unavailable');
    await expect(breaker.run(fail)).rejects.toThrow('circuit is open');
    expect(fail).toHaveBeenCalledTimes(3);

    now = 5000;
    let resolveProbe!: (value: string) => void;
    const probe = breaker.run(
      () =>
        new Promise<string>((resolve) => {
          resolveProbe = resolve;
        }),
    );
    await expect(breaker.run(fail)).rejects.toThrow('circuit is open');
    resolveProbe('healthy');
    await expect(probe).resolves.toBe('healthy');
    await expect(breaker.run(async () => 'healthy')).resolves.toBe('healthy');
  });
});

describe('account status bounded retry', () => {
  const { privateKey: key } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const createClient = (fetchImpl: typeof fetch) =>
    importPrivateKey(key.export({ type: 'pkcs8', format: 'pem' }).toString()).then(
      (privateKey) =>
        new UserStatusClient({
          authUrl: 'http://auth.test',
          issuer: 'api-gateway',
          audience: 'auth-service',
          privateKey,
          fetchImpl,
        }),
    );

  it('retries once on a transient response and stops at the second response', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(null, { status: 503 }));
    const client = await createClient(fetchImpl);
    await expect(client.check('student', 'request')).rejects.toThrow('HTTP 503');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns a definitive account response without replaying the lookup', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    const client = await createClient(fetchImpl);
    await expect(client.check('student', 'request')).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
