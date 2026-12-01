import {
  AxiosError,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';
import type { AuthUser, Role } from '../src/features/auth/roles';
import type { SessionPayload } from '../src/store/auth';
import { useAuthStore } from '../src/store/auth';

export interface FakeResponse {
  status: number;
  data?: unknown;
}
export type Handler = (config: InternalAxiosRequestConfig) => FakeResponse | Promise<FakeResponse>;

/** Axios adapter driven by a handler. Non-2xx responses reject exactly like real axios. */
export function makeAdapter(
  handler: Handler,
): AxiosAdapter & { calls: InternalAxiosRequestConfig[] } {
  const calls: InternalAxiosRequestConfig[] = [];
  const adapter = (async (config: InternalAxiosRequestConfig) => {
    calls.push(config);
    const r = await handler(config);
    const response: AxiosResponse = {
      data: r.data ?? {},
      status: r.status,
      statusText: '',
      headers: {},
      config,
    };
    if (r.status >= 200 && r.status < 300) return response;
    throw new AxiosError(`HTTP ${r.status}`, AxiosError.ERR_BAD_REQUEST, config, null, response);
  }) as AxiosAdapter & { calls: InternalAxiosRequestConfig[] };
  adapter.calls = calls;
  return adapter;
}

export function user(role: Role = 'student', over: Partial<AuthUser> = {}): AuthUser {
  return {
    id: `id-${role}`,
    name: `Test ${role[0]!.toUpperCase()}${role.slice(1)}`,
    email: `${role}@example.com`,
    role,
    outletId: role === 'staff' ? 'main-canteen' : null,
    rollNo: null,
    phone: null,
    isBlocked: false,
    ...over,
  };
}

export function session(role: Role = 'student', accessToken = 'tok-1'): SessionPayload {
  return { accessToken, expiresIn: 900, user: user(role) };
}

export function signedInAs(role: Role, accessToken = 'tok-1'): void {
  useAuthStore.getState().setSession(session(role, accessToken));
}

export const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function envelopeError(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): FakeResponse {
  return {
    status,
    data: {
      success: false,
      error: { code, message, ...(details ? { details } : {}) },
      requestId: 'r',
    },
  };
}
