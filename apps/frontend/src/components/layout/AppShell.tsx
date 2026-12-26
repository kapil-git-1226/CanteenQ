import { NavLink } from 'react-router-dom';
import { useAuthStore } from '../../store/auth';
import { homeFor } from '../../features/auth/roles';
import { ThemeToggle } from '../ui/ThemeToggle';
import { AnimatedOutlet } from './AnimatedOutlet';
import { SkipLink } from './SkipLink';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-control px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? 'text-maroon' : 'text-ink-soft hover:text-ink'
  }`;

/** Shell for public pages (platform status, design tokens). */
export function AppShell() {
  const user = useAuthStore((s) => s.user);
  return (
    <div className="min-h-screen bg-cream text-ink">
      <SkipLink />
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-content items-center justify-between gap-4 px-4 py-3">
          <NavLink to="/" className="font-display text-2xl font-semibold text-maroon">
            CanteenQ
          </NavLink>
          <nav aria-label="Primary" className="flex items-center gap-1">
            <NavLink to="/status" className={linkClass}>
              Status
            </NavLink>
            <NavLink to="/design" className={linkClass}>
              Design
            </NavLink>
            <NavLink to={user ? homeFor(user.role) : '/login'} className={linkClass}>
              {user ? 'My account' : 'Sign in'}
            </NavLink>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-content px-4 py-8">
        <AnimatedOutlet />
      </main>
    </div>
  );
}
