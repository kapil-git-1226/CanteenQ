import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Spinner } from '../../components/ui/Spinner';
import { useAuthStore } from '../../store/auth';
import { homeFor, type Role } from './roles';

/**
 * Client-side routing guard. It is a usability layer only: every API call is authorised again by
 * the gateway and the owning service, so bypassing this guard grants nothing.
 */
export function ProtectedRoute({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  const location = useLocation();

  if (status === 'unknown') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream text-ink-soft">
        <Spinner label="Restoring your session" />
      </div>
    );
  }
  if (status === 'anonymous' || !user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  if (!roles.includes(user.role)) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

/** Sends signed-in users away from login/register to their role's home. */
export function PublicOnlyRoute({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  if (status === 'authenticated' && user) return <Navigate to={homeFor(user.role)} replace />;
  return <>{children}</>;
}

export function RoleRedirect() {
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);
  if (status === 'unknown') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-cream text-ink-soft">
        <Spinner label="Restoring your session" />
      </div>
    );
  }
  return <Navigate to={user ? homeFor(user.role) : '/login'} replace />;
}
