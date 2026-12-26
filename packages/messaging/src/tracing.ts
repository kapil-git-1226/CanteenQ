import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';

const tracer = trace.getTracer('canteenq.rabbitmq');

export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier['traceparent'];
}

export async function traceDelivery<T>(
  operation: 'publish' | 'process',
  type: string,
  traceparent: unknown,
  run: () => Promise<T>,
): Promise<T> {
  const parent =
    typeof traceparent === 'string'
      ? propagation.extract(ROOT_CONTEXT, { traceparent })
      : context.active();
  return tracer.startActiveSpan(
    `${operation} ${type}`,
    {
      kind: operation === 'publish' ? SpanKind.PRODUCER : SpanKind.CONSUMER,
      attributes: { 'messaging.system': 'rabbitmq', 'messaging.operation.type': operation },
    },
    parent,
    async (span) => {
      try {
        return await run();
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}
