import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetRefreshState, createApiClient, toApiError } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { delay, envelopeError, makeAdapter, session, signedInAs } from './helpers';

beforeEach(() => {
  __resetRefreshState();
  useAuthStore.getState().clearSession();
});

const ok = (data: unknown = { ok: true }) => ({ status: 200, data });

describe('request authorisation', () => {
  it('attaches the in-memory bearer token', async () => {
    signedInAs('student', 'tok-abc');
    const adapter = makeAdapter(() => ok());
    await createApiClient({ adapter }).http.get('/anything');
    expect(adapter.calls[0]!.headers.get('Authorization')).toBe('Bearer tok-abc');
  });

  it('never persists the access token to web storage', () => {
    signedInAs('student', 'super-secret-token');
    for (const store of [localStorage, sessionStorage]) {
      expect(JSON.stringify({ ...store })).not.toContain('super-secret-token');
    }
  });

  it('always sends credentials so the httpOnly refresh cookie travels', () => {
    expect(
      createApiClient({ adapter: makeAdapter(() => ok()) }).http.defaults.withCredentials,
    ).toBe(true);
  });
});

describe('single-flight refresh', () => {
  it('concurrent 401s share ONE refresh call and every request is retried with the new token', async () => {
    signedInAs('student', 'tok-old');
    let refreshCalls = 0;
    const adapter = makeAdapter(async (config) => {
      if (config.url === '/auth/refresh') {
        refreshCalls++;
        await delay(30);
        return ok({ success: true, data: session('student', 'tok-new') });
      }
      return config.headers.get('Authorization') === 'Bearer tok-new'
        ? ok({ id: config.url })
        : { status: 401 };
    });
    const { http } = createApiClient({ adapter });

    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => http.get(`/data/${i}`)));

    expect(refreshCalls).toBe(1);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(useAuthStore.getState().accessToken).toBe('tok-new');
    // each request: one failed attempt + one retry
    expect(adapter.calls.filter((c) => c.url?.startsWith('/data')).length).toBe(12);
  });

  it('retries a request at most once (no refresh loop)', async () => {
    signedInAs('student', 'tok-old');
    let refreshCalls = 0;
    const adapter = makeAdapter((config) => {
      if (config.url === '/auth/refresh') {
        refreshCalls++;
        return ok({ success: true, data: session('student', 'tok-new') });
      }
      return { status: 401 }; // still 401 even with a fresh token
    });
    await expect(createApiClient({ adapter }).http.get('/data')).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(refreshCalls).toBe(1);
    expect(adapter.calls.filter((c) => c.url === '/data')).toHaveLength(2);
  });

  it('a definitive refresh rejection (401) signs the user out and rejects the request', async () => {
    signedInAs('student', 'tok-old');
    const adapter = makeAdapter((config) =>
      config.url === '/auth/refresh' ? envelopeError(401, 'UNAUTHENTICATED', 'x') : { status: 401 },
    );
    await expect(createApiClient({ adapter }).http.get('/data')).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it('a 409 refresh race is retried with the cookie the other tab just received (no logout)', async () => {
    signedInAs('student', 'tok-old');
    let refreshCalls = 0;
    const adapter = makeAdapter((config) => {
      if (config.url === '/auth/refresh') {
        refreshCalls++;
        return refreshCalls < 3
          ? envelopeError(409, 'CONFLICT', 'in progress', { reason: 'REFRESH_IN_PROGRESS' })
          : ok({ success: true, data: session('student', 'tok-new') });
      }
      return config.headers.get('Authorization') === 'Bearer tok-new' ? ok() : { status: 401 };
    });
    const res = await createApiClient({ adapter, conflictRetryMs: 1 }).http.get('/data');
    expect(res.status).toBe(200);
    expect(refreshCalls).toBe(3);
    expect(useAuthStore.getState().status).toBe('authenticated');
  });

  it('a network failure during refresh keeps the session (no spurious logout)', async () => {
    signedInAs('student', 'tok-old');
    const adapter = makeAdapter((config) => {
      if (config.url === '/auth/refresh') throw new Error('Network Error');
      return { status: 401 };
    });
    await expect(createApiClient({ adapter }).http.get('/data')).rejects.toThrow();
    expect(useAuthStore.getState().status).toBe('authenticated');
  });

  it('login/register/logout 401s never trigger a refresh', async () => {
    const adapter = makeAdapter(() => envelopeError(401, 'UNAUTHENTICATED', 'bad creds'));
    const { http } = createApiClient({ adapter });
    for (const url of ['/auth/login', '/auth/register', '/auth/logout']) {
      await expect(http.post(url, {})).rejects.toMatchObject({ response: { status: 401 } });
    }
    expect(adapter.calls.every((c) => c.url !== '/auth/refresh')).toBe(true);
    expect(adapter.calls).toHaveLength(3);
  });

  it('uses the Web Locks API when available so tabs do not rotate simultaneously', async () => {
    signedInAs('student', 'tok-old');
    const request = vi.fn((_name: string, cb: () => Promise<unknown>) => cb());
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
    try {
      const adapter = makeAdapter((config) =>
        config.url === '/auth/refresh'
          ? ok({ success: true, data: session('student', 'tok-new') })
          : config.headers.get('Authorization') === 'Bearer tok-new'
            ? ok()
            : { status: 401 },
      );
      await createApiClient({ adapter }).http.get('/data');
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]![0]).toBe('canteenq-refresh');
    } finally {
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    }
  });
});

describe('toApiError', () => {
  it('extracts validation field errors and reasons', async () => {
    const adapter = makeAdapter(() =>
      envelopeError(400, 'VALIDATION_ERROR', 'Request validation failed', [
        { path: 'email', message: 'invalid email' },
      ]),
    );
    const err = await createApiClient({ adapter })
      .http.post('/x')
      .catch((e: unknown) => toApiError(e));
    expect(err).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      fieldErrors: { email: 'invalid email' },
    });

    const reason = await createApiClient({
      adapter: makeAdapter(() =>
        envelopeError(403, 'FORBIDDEN', 'blocked', { reason: 'ACCOUNT_BLOCKED' }),
      ),
    })
      .http.post('/x')
      .catch((e: unknown) => toApiError(e));
    expect(reason).toMatchObject({ status: 403, reason: 'ACCOUNT_BLOCKED' });
  });

  it('reports a friendly message for network failures', async () => {
    const adapter = makeAdapter(() => {
      throw Object.assign(new Error('Network Error'), { isAxiosError: true, response: undefined });
    });
    const err = toApiError(
      await createApiClient({ adapter })
        .http.get('/x')
        .catch((e: unknown) => e),
    );
    expect(err.message).toMatch(/Cannot reach the server|Something went wrong/);
  });
});
