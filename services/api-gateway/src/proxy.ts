import type { IncomingMessage, ServerResponse } from 'node:http';
import { createProxyMiddleware } from 'http-proxy-middleware';
import type { RequestHandler } from 'express';
import { outgoingTraceHeaders } from '@canteenq/http-common';
import { isSpoofableHeader } from './middleware/sanitize-headers.js';

export interface ProxyOptions {
  target: string;
  timeoutMs: number;
}

function envelope(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      success: false,
      error: { code, message },
      requestId: res.getHeader('x-request-id') ?? 'unknown',
    }),
  );
}

/**
 * Streams the request to the owning service without parsing or re-serialising the body. Failures
 * become envelope errors: unreachable -> 503, timeout -> 503 (never a stack trace or upstream text).
 */
export function createServiceProxy(options: ProxyOptions): RequestHandler {
  return createProxyMiddleware<IncomingMessage, ServerResponse>({
    target: options.target,
    changeOrigin: false,
    xfwd: true,
    proxyTimeout: options.timeoutMs,
    timeout: options.timeoutMs,
    on: {
      proxyReq: (proxyReq) => {
        // Defence in depth: nothing spoofable reaches a service even if middleware order changes.
        for (const name of proxyReq.getHeaderNames()) {
          if (isSpoofableHeader(name) || ['traceparent', 'tracestate', 'baggage'].includes(name)) {
            proxyReq.removeHeader(name);
          }
        }
        for (const [name, value] of Object.entries(outgoingTraceHeaders())) {
          proxyReq.setHeader(name, value);
        }
      },
      error: (_err, _req, res) => {
        if ('setHeader' in res)
          envelope(res as ServerResponse, 503, 'UNAVAILABLE', 'Service unavailable');
        else (res as { destroy: () => void }).destroy();
      },
    },
  }) as unknown as RequestHandler;
}
