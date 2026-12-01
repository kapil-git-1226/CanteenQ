import type { AccessClaims, AuthSession, LoginRequest, RegisterRequest } from '@canteenq/contracts';
import { AppError } from '@canteenq/http-common';
import type { AuthConfig } from '../config/context.js';
import { toUserDto } from '../domain/user-dto.js';
import type { UserRecord } from '../models/user.model.js';
import { DuplicateEmailError, type UserRepository } from '../repositories/user.repository.js';
import type { PasswordService } from './password.service.js';
import type { IssuedRefresh, SessionService } from './session.service.js';
import type { TokenService } from './token.service.js';

export interface SessionTokens {
  session: AuthSession;
  refresh: IssuedRefresh;
}

export class AuthService {
  constructor(
    private readonly config: AuthConfig,
    private readonly users: UserRepository,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionService,
  ) {}

  private async buildTokens(user: UserRecord, refresh: IssuedRefresh): Promise<SessionTokens> {
    const { token, expiresIn } = await this.tokens.issueAccessToken(user);
    return { session: { accessToken: token, expiresIn, user: toUserDto(user) }, refresh };
  }

  /** Public registration always creates a student. Role is never taken from the request. */
  async register(input: RegisterRequest, userAgent: string | undefined): Promise<SessionTokens> {
    const domain = this.config.allowedEmailDomain;
    if (domain && !input.email.endsWith(`@${domain}`)) {
      throw new AppError('VALIDATION_ERROR', `Email must be an @${domain} address`, {
        reason: 'EMAIL_DOMAIN_NOT_ALLOWED',
      });
    }
    const passwordHash = await this.passwords.hash(input.password);
    let user: UserRecord;
    try {
      user = await this.users.create({
        name: input.name,
        email: input.email,
        passwordHash,
        role: 'student',
        rollNo: input.rollNo,
        phone: input.phone,
      });
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        throw new AppError('CONFLICT', 'Email is already registered', { reason: 'EMAIL_TAKEN' });
      }
      throw err;
    }
    return this.buildTokens(user, await this.sessions.start(user._id, userAgent));
  }

  async login(input: LoginRequest, userAgent: string | undefined): Promise<SessionTokens> {
    const user = await this.users.findByEmail(input.email);
    const ok = user
      ? await this.passwords.verify(input.password, user.passwordHash)
      : await this.passwords.verifyAgainstDummy(input.password);
    if (!user || !ok) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password', {
        reason: 'INVALID_CREDENTIALS',
      });
    }
    // Reported only after the password was proven, so blocked status is not leaked to guessers.
    if (user.isBlocked)
      throw new AppError('FORBIDDEN', 'Account is blocked', { reason: 'ACCOUNT_BLOCKED' });
    return this.buildTokens(user, await this.sessions.start(user._id, userAgent));
  }

  async refresh(rawToken: unknown, userAgent: string | undefined): Promise<SessionTokens> {
    const { user, ...refresh } = await this.sessions.rotate(rawToken, userAgent);
    return this.buildTokens(user, refresh);
  }

  logout(rawToken: unknown): Promise<void> {
    return this.sessions.revokeByToken(rawToken);
  }

  /**
   * Fresh check against the database: the access token is stateless, so blocks and role changes
   * are enforced here by comparing `tokenVersion`. Used for `/me` and every admin mutation.
   */
  async requireCurrentUser(claims: Pick<AccessClaims, 'sub' | 'tv'>): Promise<UserRecord> {
    const user = await this.users.findById(claims.sub);
    if (!user)
      throw new AppError('UNAUTHENTICATED', 'Account not found', { reason: 'TOKEN_REVOKED' });
    if (user.isBlocked)
      throw new AppError('FORBIDDEN', 'Account is blocked', { reason: 'ACCOUNT_BLOCKED' });
    if (user.tokenVersion !== claims.tv) {
      throw new AppError('UNAUTHENTICATED', 'Token has been revoked', { reason: 'TOKEN_REVOKED' });
    }
    return user;
  }
}
