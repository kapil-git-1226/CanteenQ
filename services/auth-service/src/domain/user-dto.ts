import type { UserDto, UserStatus } from '@canteenq/contracts';
import type { UserRecord } from '../models/user.model.js';

/** Public projection: never includes the password hash or token version. */
export function toUserDto(u: UserRecord): UserDto {
  return {
    id: u._id.toString(),
    name: u.name,
    email: u.email,
    role: u.role,
    outletId: u.outletId ?? null,
    rollNo: u.rollNo ?? null,
    phone: u.phone ?? null,
    isBlocked: u.isBlocked,
    noShowCount: u.noShowCount,
    createdAt: u.createdAt.toISOString(),
  };
}

export function toUserStatus(u: UserRecord): UserStatus {
  return {
    userId: u._id.toString(),
    role: u.role,
    outletId: u.outletId ?? null,
    isBlocked: u.isBlocked,
    tokenVersion: u.tokenVersion,
  };
}

export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
