import { create } from 'zustand';
import type { AuthUser } from '../features/auth/roles';

export interface SessionPayload {
  accessToken: string;
  expiresIn: number;
  user: AuthUser;
}

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous';

interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  /** Kept in memory only: never written to localStorage/sessionStorage (XSS exposure). */
  accessToken: string | null;
  setSession: (session: SessionPayload) => void;
  clearSession: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  status: 'unknown',
  user: null,
  accessToken: null,
  setSession: (s) => set({ status: 'authenticated', user: s.user, accessToken: s.accessToken }),
  clearSession: () => set({ status: 'anonymous', user: null, accessToken: null }),
}));
