import { RETRY_DELAYS_MS } from '@canteenq/contracts';
import { describe, expect, it } from 'vitest';
import { jitteredDelayMs } from '../src/consumer.js';
import { MetricsRegistry, metricKey } from '../src/metrics.js';

describe('retry jitter', () => {
  it('stays between 80% and 100% of the ladder delay, so it never exceeds the queue TTL', () => {
    for (const delay of RETRY_DELAYS_MS) {
      expect(jitteredDelayMs(delay, () => 0)).toBe(Math.round(delay * 0.8));
      expect(jitteredDelayMs(delay, () => 1)).toBe(delay);
      for (let i = 0; i < 50; i++) {
        const v = jitteredDelayMs(delay);
        expect(v).toBeGreaterThanOrEqual(Math.round(delay * 0.8));
        expect(v).toBeLessThanOrEqual(delay);
      }
    }
  });

  it('spreads a burst: not every retry gets the same delay', () => {
    const delays = new Set(Array.from({ length: 30 }, () => jitteredDelayMs(30_000)));
    expect(delays.size).toBeGreaterThan(1);
  });
});

describe('metrics registry', () => {
  it('builds a stable key with sorted labels', () => {
    expect(metricKey('m')).toBe('m');
    expect(metricKey('m', { b: '2', a: '1' })).toBe('m{a="1",b="2"}');
  });

  it('counts per label set and reports gauges in a snapshot', () => {
    const r = new MetricsRegistry();
    r.inc('consumed', { queue: 'q', result: 'ok' });
    r.inc('consumed', { queue: 'q', result: 'ok' }, 2);
    r.inc('consumed', { queue: 'q', result: 'retry' });
    r.set('pending', 7);
    r.set('pending', 3);
    expect(r.counter('consumed', { queue: 'q', result: 'ok' })).toBe(3);
    expect(r.counter('consumed', { queue: 'q', result: 'retry' })).toBe(1);
    expect(r.counter('consumed', { queue: 'other', result: 'ok' })).toBe(0);
    expect(r.snapshot()).toEqual({
      counters: { 'consumed{queue="q",result="ok"}': 3, 'consumed{queue="q",result="retry"}': 1 },
      gauges: { pending: 3 },
    });
    r.reset();
    expect(r.snapshot()).toEqual({ counters: {}, gauges: {} });
  });
});
