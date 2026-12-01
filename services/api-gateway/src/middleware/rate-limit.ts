import type { Request, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';

export interface LimiterConfig {
  windowMs: number;
  limit: number;
}

/** Separate limiters per route class (auth, general; checkout/pickup/webhook arrive later). */
export function createLimiter(name: string, config: LimiterConfig): RequestHandler {
  return rateLimit({
    windowMs: config.windowMs,
    limit: config.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (req: Request, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests, slow down',
          details: { limiter: name },
        },
        requestId: res.getHeader('x-request-id'),
      });
    },
  });
}
