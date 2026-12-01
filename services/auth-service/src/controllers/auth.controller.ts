import {
  REFRESH_COOKIE_NAME,
  loginRequestSchema,
  registerRequestSchema,
} from '@canteenq/contracts';
import { AppError } from '@canteenq/http-common';
import type { Request, RequestHandler } from 'express';
import type { AuthConfig } from '../config/context.js';
import { toUserDto } from '../domain/user-dto.js';
import type { UserRecord } from '../models/user.model.js';
import type { AuthService } from '../services/auth.service.js';
import { clearRefreshCookie, setRefreshCookie } from './cookies.js';

const userAgent = (req: Request) => req.get('user-agent') ?? undefined;

export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: AuthConfig,
  ) {}

  register: RequestHandler = async (req, res) => {
    const input = registerRequestSchema.parse(req.body);
    const { session, refresh } = await this.auth.register(input, userAgent(req));
    setRefreshCookie(res, refresh, this.config);
    res.status(201).json({ success: true, data: session });
  };

  login: RequestHandler = async (req, res) => {
    const input = loginRequestSchema.parse(req.body);
    const { session, refresh } = await this.auth.login(input, userAgent(req));
    setRefreshCookie(res, refresh, this.config);
    res.json({ success: true, data: session });
  };

  refresh: RequestHandler = async (req, res) => {
    try {
      const { session, refresh } = await this.auth.refresh(
        (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE_NAME],
        userAgent(req),
      );
      setRefreshCookie(res, refresh, this.config);
      res.json({ success: true, data: session });
    } catch (err) {
      // A definitive rejection (401) invalidates the cookie. A 409 race keeps it: the winning tab
      // already received the successor cookie.
      if (err instanceof AppError && err.status === 401) clearRefreshCookie(res, this.config);
      throw err;
    }
  };

  logout: RequestHandler = async (req, res) => {
    await this.auth.logout(
      (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE_NAME],
    );
    clearRefreshCookie(res, this.config);
    res.json({ success: true, data: { loggedOut: true } });
  };

  me: RequestHandler = (_req, res) => {
    const user = res.locals['currentUser'] as UserRecord;
    res.json({ success: true, data: { user: toUserDto(user) } });
  };
}
