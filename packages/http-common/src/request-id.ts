import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { HEADER_REQUEST_ID } from '@canteenq/contracts';
import type { RequestHandler } from 'express';

/** Only accept sane inbound IDs; anything else is replaced to prevent log injection. */
const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;

const ids = new WeakMap<IncomingMessage, string>();

export const requestIdMiddleware: RequestHandler = (req, res, next) => {
  const inbound = req.header(HEADER_REQUEST_ID);
  const id = inbound !== undefined && VALID_ID.test(inbound) ? inbound : randomUUID();
  ids.set(req, id);
  res.setHeader(HEADER_REQUEST_ID, id);
  next();
};

export function getRequestId(req: IncomingMessage): string {
  return ids.get(req) ?? 'unknown';
}
