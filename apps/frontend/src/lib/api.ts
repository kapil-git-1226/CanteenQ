import axios, {
  AxiosError,
  type AxiosAdapter,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from 'axios';
import { useAuthStore, type SessionPayload } from '../store/auth';
import { API_URL } from './env';

export interface ApiErrorInfo {
  status: number | null;
  code: string;
  reason: string | null;
  message: string;
  fieldErrors: Record<string, string>;
}

interface ErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: { reason?: string } | { path: string; message: string }[];
  };
}

/** Normalise any failure into something a form can render. Never exposes raw server internals. */
export function toApiError(err: unknown): ApiErrorInfo {
  if (axios.isAxiosError(err)) {
    const body = err.response?.data as ErrorBody | undefined;
    const details = body?.error?.details;
    const fieldErrors: Record<string, string> = {};
    let reason: string | null = null;
    if (Array.isArray(details)) {
      for (const d of details) if (d.path && !fieldErrors[d.path]) fieldErrors[d.path] = d.message;
    } else if (details && typeof details.reason === 'string') {
      reason = details.reason;
    }
    return {
      status: err.response?.status ?? null,
      code: body?.error?.code ?? (err.response ? 'ERROR' : 'NETWORK'),
      reason,
      message: err.response
        ? (body?.error?.message ?? 'Something went wrong')
        : 'Cannot reach the server. Check your connection and try again.',
      fieldErrors,
    };
  }
  return {
    status: null,
    code: 'ERROR',
    reason: null,
    message: 'Something went wrong',
    fieldErrors: {},
  };
}

/** Endpoints that must never trigger the refresh-and-retry path. */
const NO_REFRESH = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'];

interface RetriableConfig extends InternalAxiosRequestConfig {
  _retried?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let inflight: Promise<string | null> | null = null;

export interface ApiClientOptions {
  baseURL?: string;
  adapter?: AxiosAdapter;
  /** Delay between retries when the server reports a refresh race (409). */
  conflictRetryMs?: number;
}

export function createApiClient(options: ApiClientOptions = {}): {
  http: AxiosInstance;
  refreshAccessToken: () => Promise<string | null>;
} {
  const http = axios.create({
    baseURL: options.baseURL ?? API_URL,
    withCredentials: true, // the httpOnly refresh cookie must accompany auth calls
    timeout: 10_000,
    ...(options.adapter ? { adapter: options.adapter } : {}),
  });
  const conflictRetryMs = options.conflictRetryMs ?? 200;

  http.interceptors.request.use((config) => {
    const token = useAuthStore.getState().accessToken;
    if (token && !config.headers.has('Authorization'))
      config.headers.set('Authorization', `Bearer ${token}`);
    return config;
  });

  async function rotate(): Promise<string | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await http.post<{ data: SessionPayload }>('/auth/refresh');
        useAuthStore.getState().setSession(res.data.data);
        return res.data.data.accessToken;
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        // 409: another tab/request just rotated the token. Its Set-Cookie is already in the jar,
        // so wait briefly and retry with the new cookie instead of treating it as a logout.
        if (status === 409) {
          await sleep(conflictRetryMs * (attempt + 1));
          continue;
        }
        if (status === 401 || status === 403) {
          useAuthStore.getState().clearSession();
          return null;
        }
        throw err; // network/server failure: keep the session, let the caller surface the error
      }
    }
    return null;
  }

  /**
   * Single-flight: any number of concurrent 401s share one refresh. Web Locks serialise refreshes
   * across tabs of the same browser so two tabs never rotate the same token simultaneously.
   */
  function refreshAccessToken(): Promise<string | null> {
    inflight ??= (async () => {
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      return locks ? locks.request('canteenq-refresh', rotate) : rotate();
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  http.interceptors.response.use(undefined, async (error: unknown) => {
    if (!(error instanceof AxiosError) || error.response?.status !== 401 || !error.config)
      throw error;
    const config = error.config as RetriableConfig;
    const url = config.url ?? '';
    if (config._retried || NO_REFRESH.some((p) => url.startsWith(p))) throw error;
    const token = await refreshAccessToken();
    if (!token) throw error;
    config._retried = true;
    config.headers.set('Authorization', `Bearer ${token}`);
    return http.request(config);
  });

  return { http, refreshAccessToken };
}

export const { http: api, refreshAccessToken } = createApiClient();

/** Test hook: forget any in-flight refresh. */
export function __resetRefreshState(): void {
  inflight = null;
}
