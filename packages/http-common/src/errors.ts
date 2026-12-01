import { HTTP_STATUS_BY_CODE, type ApiError, type ErrorCode } from '@canteenq/contracts';
import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { getRequestId } from './request-id.js';

export class AppError extends Error {
  readonly status: number;
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = HTTP_STATUS_BY_CODE[code];
  }

  static validation(message: string, details?: unknown): AppError {
    return new AppError('VALIDATION_ERROR', message, details);
  }
  static notFound(message = 'Resource not found'): AppError {
    return new AppError('NOT_FOUND', message);
  }
  static unavailable(message = 'Service unavailable'): AppError {
    return new AppError('UNAVAILABLE', message);
  }
}

export function errorBody(
  req: Request,
  code: ErrorCode,
  message: string,
  details?: unknown,
): ApiError {
  return {
    success: false,
    error: { code, message, ...(details === undefined ? {} : { details }) },
    requestId: getRequestId(req),
  };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json(errorBody(req, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
};

/** Single error-to-envelope translation point. Never leaks stack traces or internal messages. */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json(errorBody(req, err.code, err.message, err.details));
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json(
      errorBody(
        req,
        'VALIDATION_ERROR',
        'Request validation failed',
        err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      ),
    );
    return;
  }
  const maybe = err as { type?: string; status?: number; statusCode?: number };
  if (maybe.type === 'entity.too.large') {
    res.status(400).json(errorBody(req, 'VALIDATION_ERROR', 'Request body too large'));
    return;
  }
  if (maybe.type === 'entity.parse.failed') {
    res.status(400).json(errorBody(req, 'VALIDATION_ERROR', 'Malformed JSON body'));
    return;
  }
  (req as Request & { log?: { error: (o: unknown, m: string) => void } }).log?.error(
    { err },
    'unhandled error',
  );
  res.status(500).json(errorBody(req, 'INTERNAL_ERROR', 'Internal server error'));
};
