import { pino, type DestinationStream, type Logger } from 'pino';
import { context, isSpanContextValid, trace } from '@opentelemetry/api';

export type { Logger } from 'pino';

/**
 * Paths that must never reach logs: credentials, bearer tokens, cookies, pickup codes and raw
 * payment payloads (planning.md section 7).
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-service-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.pickupCode',
  '*.secret',
  '*.rawPayload',
  'password',
  'token',
  'pickupCode',
  'authorization',
  'uri',
  'url.password',
];

export interface LoggerOptions {
  service: string;
  level?: string;
  /** Test hook: capture output instead of writing to stdout. */
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level ?? 'info',
      base: { service: options.service },
      mixin: () => {
        const span = trace.getSpanContext(context.active());
        return span && isSpanContextValid(span)
          ? { trace_id: span.traceId, span_id: span.spanId }
          : {};
      },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    },
    options.destination,
  );
}

/** Strip credentials from a connection string so it is safe to log. */
export function maskUri(uri: string): string {
  return uri.replace(/\/\/([^:/@]+):([^@]*)@/, '//$1:***@');
}
