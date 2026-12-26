export type MetricLabels = Record<string, string>;

export interface MetricsSnapshot {
  counters: Record<string, number>;
  gauges: Record<string, number>;
}

/** `name{a="1",b="2"}` with sorted labels, so the same series always has the same key. */
export function metricKey(name: string, labels?: MetricLabels): string {
  if (!labels || Object.keys(labels).length === 0) return name;
  const body = Object.keys(labels)
    .sort()
    .map((k) => `${k}="${labels[k]}"`)
    .join(',');
  return `${name}{${body}}`;
}

/**
 * Small in-process registry for the reliability counters and gauges (published, retried,
 * dead-lettered, backlog, oldest pending age). Labels must be low-cardinality (queue, result),
 * never an order or user id. Services expose this snapshot to Prometheus and local diagnostics.
 */
export class MetricsRegistry {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();

  inc(name: string, labels?: MetricLabels, by = 1): void {
    const key = metricKey(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + by);
  }

  set(name: string, value: number, labels?: MetricLabels): void {
    this.gauges.set(metricKey(name, labels), value);
  }

  counter(name: string, labels?: MetricLabels): number {
    return this.counters.get(metricKey(name, labels)) ?? 0;
  }

  gauge(name: string, labels?: MetricLabels): number | undefined {
    return this.gauges.get(metricKey(name, labels));
  }

  snapshot(): MetricsSnapshot {
    return {
      counters: Object.fromEntries(this.counters),
      gauges: Object.fromEntries(this.gauges),
    };
  }

  reset(): void {
    this.counters.clear();
    this.gauges.clear();
  }
}

/** The process-wide registry used by the shared consumer, relay and workers. */
export const metrics = new MetricsRegistry();
