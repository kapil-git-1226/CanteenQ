import { api, refreshAccessToken } from '../../lib/api';
import { useAuthStore, type SessionPayload } from '../../store/auth';
import { useCartStore } from '../../store/cart';
import type { LoginValues, RegisterValues } from './schemas';

/** Restore a session from the httpOnly refresh cookie when the app loads. */
export async function bootstrapSession(): Promise<void> {
  try {
    const token = await refreshAccessToken();
    if (!token) useAuthStore.getState().clearSession();
  } catch {
    // Server unreachable: treat as signed out; the login form reports connectivity itself.
    useAuthStore.getState().clearSession();
  }
}

export async function login(values: LoginValues): Promise<SessionPayload> {
  const res = await api.post<{ data: SessionPayload }>('/auth/login', values);
  useAuthStore.getState().setSession(res.data.data);
  return res.data.data;
}

/** Sends only name, email and password. Role is never part of the request. */
export async function register(values: RegisterValues): Promise<SessionPayload> {
  const { name, email, password } = values;
  const res = await api.post<{ data: SessionPayload }>('/auth/register', { name, email, password });
  useAuthStore.getState().setSession(res.data.data);
  return res.data.data;
}

export async function logout(): Promise<void> {
  try {
    await api.post('/auth/logout');
  } finally {
    useAuthStore.getState().clearSession();
    // A cart on a shared device must not carry over to the next person.
    useCartStore.getState().clear();
  }
}
