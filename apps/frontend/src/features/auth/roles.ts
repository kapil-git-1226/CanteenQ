export type Role = 'student' | 'staff' | 'admin';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  outletId: string | null;
  rollNo: string | null;
  phone: string | null;
  isBlocked: boolean;
}

/** Where each role lands after sign-in. */
export const ROLE_HOME: Record<Role, string> = {
  student: '/app',
  staff: '/staff',
  admin: '/admin',
};

export function homeFor(role: Role): string {
  return ROLE_HOME[role];
}

export interface NavEntry {
  to: string;
  label: string;
}

/** Only pages that exist today. Later phases add entries (menu, cart, kitchen board, analytics). */
export const ROLE_NAV: Record<Role, NavEntry[]> = {
  student: [
    { to: '/app', label: 'Home' },
    { to: '/app/menu', label: 'Menu' },
    { to: '/app/slots', label: 'Pickup' },
    { to: '/app/orders', label: 'Orders' },
    { to: '/app/profile', label: 'Profile' },
  ],
  staff: [
    { to: '/staff', label: 'Kitchen' },
    { to: '/staff/pickup', label: 'Pickup' },
    { to: '/staff/stock', label: 'Stock' },
  ],
  admin: [
    { to: '/admin', label: 'Overview' },
    { to: '/admin/menu', label: 'Menu' },
    { to: '/admin/slots', label: 'Slots' },
    { to: '/admin/analytics', label: 'Analytics' },
  ],
};
