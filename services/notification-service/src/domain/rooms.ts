export type Role = 'student' | 'staff' | 'admin';

/** Who is on the other end of a socket, taken from a verified access token. */
export interface Actor {
  sub: string;
  role: Role;
  outletId?: string | undefined;
}

/** What the order service says about an order, for authorization only. */
export interface OrderAccess {
  orderId: string;
  userId: string;
  outletId: string;
}

/** Room names. A room name is the only thing that decides who receives an emission. */
export const rooms = {
  user: (userId: string) => `user:${userId}`,
  order: (orderId: string) => `order:${orderId}`,
  staff: (outletId: string) => `outlet:${outletId}:staff`,
  menu: (outletId: string) => `menu:${outletId}`,
  slots: (outletId: string) => `slots:${outletId}`,
} as const;

/** The owner of the order, staff of its outlet, or an admin. Nobody else. */
export function canJoinOrderRoom(actor: Actor, order: OrderAccess): boolean {
  if (actor.role === 'admin') return true;
  if (actor.role === 'staff') return actor.outletId === order.outletId;
  return actor.sub === order.userId;
}

/** Staff of that outlet, or an admin. A student never joins a kitchen room. */
export function canJoinStaffRoom(actor: Actor, outletId: string): boolean {
  if (actor.role === 'admin') return true;
  return actor.role === 'staff' && actor.outletId === outletId;
}
