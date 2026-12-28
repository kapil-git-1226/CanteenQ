import {
  BookOpen,
  ChartNoAxesCombined,
  CalendarClock,
  Clock,
  LayoutDashboard,
  LogOut,
  Package,
  User,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react';
import { NavLink, useNavigate } from 'react-router-dom';
import { logout } from '../../features/auth/actions';
import { ROLE_NAV, type Role } from '../../features/auth/roles';
import { CartButton } from '../../features/cart/CartButton';
import { CartDrawer } from '../../features/cart/CartDrawer';
import { useAuthStore } from '../../store/auth';
import { Button } from '../ui/Button';
import { ThemeToggle } from '../ui/ThemeToggle';
import { AnimatedOutlet } from './AnimatedOutlet';
import { SkipLink } from './SkipLink';

const ICONS: Record<string, LucideIcon> = {
  Home: UtensilsCrossed,
  Profile: User,
  Kitchen: UtensilsCrossed,
  Overview: LayoutDashboard,
  Menu: BookOpen,
  Stock: Package,
  Pickup: Clock,
  'Pickup times': CalendarClock,
  Slots: CalendarClock,
  Analytics: ChartNoAxesCombined,
};

const roleLabel: Record<Role, string> = {
  student: 'Student',
  staff: 'Kitchen staff',
  admin: 'Administrator',
};

function useSignOut() {
  const navigate = useNavigate();
  return async () => {
    await logout().catch(() => undefined);
    navigate('/login', { replace: true });
  };
}

const topLink =
  'workspace-link inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors';

function WorkspaceBrand({ role }: { role: Role }) {
  return (
    <div className="flex shrink-0 items-center gap-2.5">
      <span className="workspace-mark grid size-9 place-items-center rounded-control">
        <UtensilsCrossed size={18} aria-hidden />
      </span>
      <div className="leading-tight">
        <span className="block font-display text-xl font-semibold text-ink">CanteenQ</span>
        {role !== 'student' && (
          <span className="block text-xs text-ink-soft">{roleLabel[role]}</span>
        )}
      </div>
    </div>
  );
}

function BrandAndUser({ onSignOut }: { onSignOut: () => void }) {
  const user = useAuthStore((s) => s.user);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="hidden max-w-28 truncate text-sm text-ink-soft lg:inline" title={user?.name}>
        {user?.name}
      </span>
      {user?.role === 'student' && <CartButton />}
      <ThemeToggle />
      <Button variant="secondary" onClick={onSignOut} aria-label="Sign out">
        <LogOut aria-hidden size={16} />
        <span className="hidden sm:inline">Sign out</span>
      </Button>
    </div>
  );
}

/**
 * Role-specific chrome. Students (phones first): top nav on desktop, bottom nav on mobile.
 * Staff (tablet): large touch targets. Admin: left sidebar on desktop.
 */
export function RoleShell({ role }: { role: Role }) {
  const signOut = useSignOut();
  const nav = ROLE_NAV[role];

  if (role === 'admin') {
    return (
      <div className="min-h-screen bg-cream text-ink md:grid md:grid-cols-[240px_1fr]">
        <SkipLink />
        <aside className="border-b border-line bg-paper md:min-h-screen md:border-b-0 md:border-r">
          <div className="px-4 py-4 md:mb-3">
            <WorkspaceBrand role={role} />
          </div>
          <nav
            aria-label="Admin"
            className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:px-3"
          >
            {nav.map((n) => {
              const Icon = ICONS[n.label] ?? LayoutDashboard;
              return (
                <NavLink key={n.to} to={n.to} end className={topLink}>
                  <Icon aria-hidden size={18} />
                  {n.label}
                </NavLink>
              );
            })}
          </nav>
        </aside>
        <div className="min-w-0">
          <header className="flex justify-end border-b border-line bg-paper px-4 py-3">
            <BrandAndUser onSignOut={signOut} />
          </header>
          <main id="main-content" tabIndex={-1} className="mx-auto max-w-content px-4 py-8">
            <AnimatedOutlet />
          </main>
        </div>
      </div>
    );
  }

  const staff = role === 'staff';
  return (
    <div className={`min-h-screen bg-cream text-ink ${staff ? '' : 'pb-20 md:pb-0'}`}>
      <SkipLink />
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-content flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3">
          <WorkspaceBrand role={role} />
          <nav
            aria-label="Primary"
            className={
              staff
                ? 'order-last flex w-full items-center gap-1 overflow-x-auto md:order-none md:w-auto'
                : 'hidden shrink-0 items-center gap-1 md:flex'
            }
          >
            {nav.map((n) => (
              <NavLink key={n.to} to={n.to} end className={topLink}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <BrandAndUser onSignOut={signOut} />
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-content px-4 py-8">
        <AnimatedOutlet />
      </main>
      {!staff && <CartDrawer />}
      {!staff && (
        <nav
          aria-label="Bottom"
          className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-paper md:hidden"
        >
          {nav.map((n) => {
            const Icon = ICONS[n.label] ?? User;
            return (
              <NavLink
                key={n.to}
                to={n.to}
                end
                className={({ isActive }) =>
                  `flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium ${
                    isActive ? 'bg-cream text-maroon' : 'text-ink-soft'
                  }`
                }
              >
                <Icon aria-hidden size={20} />
                {n.label}
              </NavLink>
            );
          })}
        </nav>
      )}
    </div>
  );
}
