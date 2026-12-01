import type { CreateStaffRequest, ListUsersQuery, UserDto } from '@canteenq/contracts';
import { AppError } from '@canteenq/http-common';
import { toUserDto } from '../domain/user-dto.js';
import type { SessionRepository } from '../repositories/session.repository.js';
import { DuplicateEmailError, type UserRepository } from '../repositories/user.repository.js';
import type { PasswordService } from './password.service.js';
import { inTransaction } from './session.service.js';

export class UserAdminService {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly passwords: PasswordService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: ListUsersQuery): Promise<{ items: UserDto[]; total: number }> {
    const { items, total } = await this.users.list(query);
    return { items: items.map(toUserDto), total };
  }

  /** Only admins reach this. Staff are bound to one outlet and cannot self-register. */
  async createStaff(input: CreateStaffRequest): Promise<UserDto> {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      const user = await this.users.create({
        name: input.name,
        email: input.email,
        passwordHash,
        role: 'staff',
        phone: input.phone,
        outletId: input.outletId,
      });
      return toUserDto(user);
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        throw new AppError('CONFLICT', 'Email is already registered', { reason: 'EMAIL_TAKEN' });
      }
      throw err;
    }
  }

  /**
   * Block or unblock. Blocking bumps `tokenVersion` and revokes every refresh session in the same
   * transaction, so the user is locked out within one access-token lifetime at most for reads and
   * immediately for any mutation (which re-checks current status).
   */
  async setBlocked(actorId: string, targetId: string, blocked: boolean): Promise<UserDto> {
    const target = await this.users.findById(targetId);
    if (!target) throw AppError.notFound('User not found');
    if (target._id.toString() === actorId) {
      throw new AppError('CONFLICT', 'You cannot block yourself', { reason: 'CANNOT_BLOCK_SELF' });
    }
    if (target.role === 'admin') {
      throw new AppError('FORBIDDEN', 'Admins cannot be blocked', { reason: 'CANNOT_BLOCK_ADMIN' });
    }
    const updated = await inTransaction(async (session) => {
      const user = await this.users.setBlocked(targetId, blocked, session);
      if (blocked) await this.sessions.revokeAllForUser(target._id, this.clock(), session);
      return user;
    });
    if (!updated) throw AppError.notFound('User not found');
    return toUserDto(updated);
  }
}
