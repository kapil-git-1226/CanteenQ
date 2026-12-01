import { AppError } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { toUserStatus } from '../domain/user-dto.js';
import type { UserRepository } from '../repositories/user.repository.js';

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i) });

export class InternalController {
  constructor(private readonly users: UserRepository) {}

  /** Authoritative current status for other services' sensitive mutations. */
  userStatus: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const user = await this.users.findById(id);
    if (!user) throw AppError.notFound('User not found');
    res.json({ success: true, data: toUserStatus(user) });
  };
}
