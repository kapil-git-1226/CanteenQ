import type { RequestHandler } from 'express';

/**
 * Identity is established only from a verified bearer token. Any client-supplied header that could
 * be mistaken for gateway-asserted identity or an internal credential is dropped at the edge.
 */
const BLOCKED = [
  /^x-user-/i,
  /^x-auth/i,
  /^x-internal-/i,
  /^x-service-/i,
  /^x-forwarded-user$/i,
  /^x-remote-user$/i,
];

export function isSpoofableHeader(name: string): boolean {
  return BLOCKED.some((rx) => rx.test(name));
}

export const sanitizeHeaders: RequestHandler = (req, _res, next) => {
  for (const name of Object.keys(req.headers)) {
    if (isSpoofableHeader(name)) delete req.headers[name];
  }
  next();
};
