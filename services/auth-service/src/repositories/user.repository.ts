import type { ListUsersQuery, Role } from '@canteenq/contracts';
import { Types, type ClientSession } from 'mongoose';
import { escapeRegex } from '../domain/user-dto.js';
import { UserModel, type UserRecord } from '../models/user.model.js';

export interface NewUser {
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  rollNo?: string | undefined;
  phone?: string | undefined;
  outletId?: string | undefined;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('email already registered');
    this.name = 'DuplicateEmailError';
  }
}

const isObjectId = (id: string) => /^[0-9a-f]{24}$/i.test(id);

export class UserRepository {
  async create(data: NewUser): Promise<UserRecord> {
    try {
      const doc = await UserModel.create({
        name: data.name,
        email: data.email,
        passwordHash: data.passwordHash,
        role: data.role,
        rollNo: data.rollNo ?? null,
        phone: data.phone ?? null,
        outletId: data.outletId ?? null,
      });
      return doc.toObject();
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw new DuplicateEmailError();
      throw err;
    }
  }

  findByEmail(email: string): Promise<UserRecord | null> {
    return UserModel.findOne({ email }).lean<UserRecord>().exec();
  }

  findById(id: string, session?: ClientSession): Promise<UserRecord | null> {
    if (!isObjectId(id)) return Promise.resolve(null);
    return UserModel.findById(new Types.ObjectId(id))
      .session(session ?? null)
      .lean<UserRecord>()
      .exec();
  }

  /** Allowlisted filters only; stable sort (createdAt, _id) so pages never shuffle. */
  async list(query: ListUsersQuery): Promise<{ items: UserRecord[]; total: number }> {
    const filter: Record<string, unknown> = {};
    if (query.role) filter['role'] = query.role;
    if (query.q) {
      const rx = new RegExp(escapeRegex(query.q), 'i');
      filter['$or'] = [{ name: rx }, { email: rx }];
    }
    const [items, total] = await Promise.all([
      UserModel.find(filter)
        .sort({ createdAt: 1, _id: 1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean<UserRecord[]>()
        .exec(),
      UserModel.countDocuments(filter).exec(),
    ]);
    return { items, total };
  }

  /** Block/unblock and bump tokenVersion so every previously issued access token is revoked. */
  setBlocked(id: string, blocked: boolean, session: ClientSession): Promise<UserRecord | null> {
    return UserModel.findOneAndUpdate(
      { _id: new Types.ObjectId(id) },
      { $set: { isBlocked: blocked }, $inc: { tokenVersion: 1 } },
      { returnDocument: 'after', session },
    )
      .lean<UserRecord>()
      .exec();
  }
}
