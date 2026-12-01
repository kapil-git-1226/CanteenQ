import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { ThemeToggle } from '../ui/ThemeToggle';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `rounded-control px-3 py-2 text-sm font-medium transition-colors ${
    isActive ? 'text-maroon' : 'text-ink-soft hover:text-ink'
  }`;

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-cream text-ink">
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-content items-center justify-between gap-4 px-4 py-3">
          <NavLink to="/" className="font-display text-2xl font-semibold text-maroon">
            CanteenQ
          </NavLink>
          <nav aria-label="Primary" className="flex items-center gap-1">
            <NavLink to="/" end className={linkClass}>
              Foundation
            </NavLink>
            <NavLink to="/design" className={linkClass}>
              Design
            </NavLink>
            <ThemeToggle />
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-content px-4 py-8">{children}</main>
    </div>
  );
}
