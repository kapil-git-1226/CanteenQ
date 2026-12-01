import {
  blockUserRequestSchema,
  createStaffRequestSchema,
  listUsersQuerySchema,
} from '@canteenq/contracts';
import { getAuth } from '@canteenq/http-common';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import type { UserAdminService } from '../services/user-admin.service.js';

const idParam = z.object({ id: z.string().regex(/^[0-9a-f]{24}$/i, 'invalid user id') });

export class AdminController {
  constructor(private readonly admin: UserAdminService) {}

  list: RequestHandler = async (req, res) => {
    const query = listUsersQuerySchema.parse(req.query);
    const { items, total } = await this.admin.list(query);
    res.json({
      success: true,
      data: items,
      meta: { page: query.page, limit: query.limit, total },
    });
  };

  createStaff: RequestHandler = async (req, res) => {
    const input = createStaffRequestSchema.parse(req.body);
    const user = await this.admin.createStaff(input);
    res.status(201).json({ success: true, data: { user } });
  };

  block: RequestHandler = async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { blocked } = blockUserRequestSchema.parse(req.body);
    const user = await this.admin.setBlocked(getAuth(res).sub, id, blocked);
    res.json({ success: true, data: { user } });
  };
}
