import { createServer } from 'node:http';
import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import type { RequestHandler } from 'express';
import type { BaseAppOptions } from './app.js';
import { evaluateReadiness } from './health.js';

const tracer = trace.getTracer('canteenq.http');
const latencyBuckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

interface Measurement {
  count: number;
  sum: number;
  buckets: number[];
}

export function observeHttp(options: BaseAppOptions): RequestHandler {
  const measurements = new Map<string, Measurement>();
  const endpoint = process.env['OTEL_EXPORTER_OTLP_ENDPOINT'];
  if (endpoint) {
    const exporter = new OTLPTraceExporter({
      url: new URL('/v1/traces', endpoint).toString(),
      timeoutMillis: 3000,
    });
    const provider = new NodeTracerProvider({
      resource: resourceFromAttributes({ 'service.name': options.service }),
      spanProcessors: [new BatchSpanProcessor(exporter, { exportTimeoutMillis: 3500 })],
    });
    provider.register();
    options.lifecycle?.onShutdown('tracing', () => provider.shutdown());
  }

  const prometheus = process.env['CANTEENQ_PROMETHEUS'] === '1';
  if (prometheus) {
    const server = createServer(async (req, res) => {
      if (req.method !== 'GET' || req.url !== '/metrics') {
        res.writeHead(404).end();
        return;
      }
      try {
        const readiness = await evaluateReadiness(options.service, options.checks ?? []);
        const lines = [
          '# TYPE http_request_duration_seconds histogram',
          '# TYPE service_ready gauge',
          `service_ready ${Number(readiness.status !== 'down' && !options.lifecycle?.isShuttingDown)}`,
          '# TYPE dependency_ready gauge',
        ];
        for (const [name, check] of Object.entries(readiness.checks)) {
          lines.push(
            `dependency_ready{dependency=${JSON.stringify(name)}} ${Number(check.status === 'up')}`,
          );
        }
        for (const [labels, measurement] of measurements) {
          for (const [i, boundary] of latencyBuckets.entries()) {
            lines.push(
              `http_request_duration_seconds_bucket{${labels},le="${boundary}"} ${measurement.buckets[i]}`,
            );
          }
          lines.push(
            `http_request_duration_seconds_bucket{${labels},le="+Inf"} ${measurement.count}`,
            `http_request_duration_seconds_count{${labels}} ${measurement.count}`,
            `http_request_duration_seconds_sum{${labels}} ${measurement.sum}`,
          );
        }
        const snapshot = options.metrics?.() as
          { counters?: Record<string, number>; gauges?: Record<string, number> } | undefined;
        for (const [type, entries] of [
          ['counter', snapshot?.counters],
          ['gauge', snapshot?.gauges],
        ] as const) {
          const declared = new Set<string>();
          for (const [series, value] of Object.entries(entries ?? {}).sort(([a], [b]) =>
            a.localeCompare(b),
          )) {
            const name = series.split('{')[0]!;
            if (!declared.has(name)) {
              lines.push(`# TYPE ${name} ${type}`);
              declared.add(name);
            }
            lines.push(`${series} ${value}`);
          }
        }
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
        res.end(lines.join('\n') + '\n');
      } catch {
        res.writeHead(503).end();
      }
    });
    server.on('error', (err) => options.logger.error({ err }, 'metrics listener failed'));
    server.listen(9464).unref();
    options.lifecycle?.onShutdown(
      'metrics',
      () => new Promise((resolve) => server.close(() => resolve())),
    );
  }

  return (req, res, next) => {
    if (!prometheus && !endpoint) return next();
    if (req.path.startsWith('/health/') || req.path === '/api/v1/health') return next();
    const method = methods.has(req.method) ? req.method : 'OTHER';
    const started = performance.now();
    const parent =
      options.service === 'api-gateway'
        ? ROOT_CONTEXT
        : propagation.extract(ROOT_CONTEXT, req.headers);
    const span = tracer.startSpan(method, { kind: SpanKind.SERVER }, parent);
    const finish = () => {
      res.off('finish', finish);
      res.off('close', finish);
      const status = res.writableFinished ? res.statusCode : 499;
      const seconds = (performance.now() - started) / 1000;
      const labels = `method="${method}",status="${status}"`;
      const measurement = measurements.get(labels) ?? {
        count: 0,
        sum: 0,
        buckets: latencyBuckets.map(() => 0),
      };
      measurement.count++;
      measurement.sum += seconds;
      latencyBuckets.forEach((boundary, i) => {
        if (seconds <= boundary) measurement.buckets[i] = (measurement.buckets[i] ?? 0) + 1;
      });
      measurements.set(labels, measurement);
      const route = req.route as { path?: unknown } | undefined;
      if (typeof route?.path === 'string') {
        span.updateName(`${method} ${route.path}`);
        span.setAttribute('http.route', route.path);
      }
      span.setAttribute('http.response.status_code', status);
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    };
    const activeContext = trace.setSpan(parent, span);
    context.with(activeContext, () => {
      res.once('finish', finish);
      res.once('close', finish);
      next();
    });
  };
}

/** Replace client-supplied trace headers at the gateway before forwarding. */
export function outgoingTraceHeaders(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return { ...(carrier['traceparent'] ? { traceparent: carrier['traceparent'] } : {}) };
}
