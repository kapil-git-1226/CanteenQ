import { signAccessToken } from '@canteenq/http-common';
import type { AuthContext } from '../config/context.js';
import type { UserRecord } from '../models/user.model.js';

export class TokenService {
  constructor(private readonly ctx: AuthContext) {}

  issueAccessToken(user: UserRecord, now: Date = new Date()) {
    const { config, keys } = this.ctx;
    return signAccessToken(
      {
        privateKey: keys.accessPrivate,
        issuer: config.issuer,
        audience: config.audience,
        ttlSeconds: config.accessTtlSeconds,
      },
      {
        sub: user._id.toString(),
        role: user.role,
        tv: user.tokenVersion,
        ...(user.outletId ? { outletId: user.outletId } : {}),
      },
      now,
    );
  }
}
