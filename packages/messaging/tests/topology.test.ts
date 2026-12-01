import { EXCHANGES, QUEUES, RETRY_DELAYS_MS, SERVICE_QUEUES } from '@canteenq/contracts';
import { describe, expect, it } from 'vitest';
import { nextDisposition } from '../src/consumer.js';
import { outboxRetryDelayMs } from '../src/outbox.js';
import { delayLabel, describeTopology, dlqName, retryQueueName } from '../src/topology.js';

describe('topology description', () => {
  const t = describeTopology([{ name: QUEUES.slotCommands }]);

  it('declares the four exchanges with the right types', () => {
    expect(t.exchanges).toEqual([
      { name: EXCHANGES.events, type: 'topic' },
      { name: EXCHANGES.commands, type: 'direct' },
      { name: EXCHANGES.retry, type: 'direct' },
      { name: EXCHANGES.dlx, type: 'direct' },
    ]);
  });

  it('gives each queue five retry queues and one DLQ', () => {
    const names = t.queues.map((q) => q.name);
    expect(names).toContain('slot.commands.v1');
    expect(names).toContain('slot.commands.v1.retry.1s');
    expect(names).toContain('slot.commands.v1.retry.5s');
    expect(names).toContain('slot.commands.v1.retry.30s');
    expect(names).toContain('slot.commands.v1.retry.2m');
    expect(names).toContain('slot.commands.v1.retry.10m');
    expect(names).toContain('slot.commands.v1.dlq');
    expect(names).toHaveLength(1 + RETRY_DELAYS_MS.length + 1);
  });

  it('retry queues dead-letter back to the original queue via the retry exchange', () => {
    const rq = t.queues.find((q) => q.name === retryQueueName('slot.commands.v1', 5000));
    expect(rq?.args).toEqual({
      'x-message-ttl': 5000,
      'x-dead-letter-exchange': EXCHANGES.retry,
      'x-dead-letter-routing-key': 'slot.commands.v1',
    });
    expect(t.bindings).toContainEqual({
      queue: 'slot.commands.v1',
      exchange: EXCHANGES.retry,
      routingKey: 'slot.commands.v1',
    });
  });

  it('main queue rejects to the DLX and DLQ is bound there', () => {
    const q = t.queues.find((x) => x.name === 'slot.commands.v1');
    expect(q?.args['x-dead-letter-exchange']).toBe(EXCHANGES.dlx);
    expect(t.bindings).toContainEqual({
      queue: dlqName('slot.commands.v1'),
      exchange: EXCHANGES.dlx,
      routingKey: 'slot.commands.v1',
    });
  });

  it('includes caller bindings', () => {
    const t2 = describeTopology([
      { name: 'x.events.v1', bindings: [{ exchange: EXCHANGES.events, routingKey: 'order.#' }] },
    ]);
    expect(t2.bindings).toContainEqual({
      queue: 'x.events.v1',
      exchange: EXCHANGES.events,
      routingKey: 'order.#',
    });
  });

  it('every service queue name is prefixed by its service (matches RabbitMQ permissions)', () => {
    for (const [svc, queues] of Object.entries(SERVICE_QUEUES)) {
      for (const q of queues) expect(q.startsWith(`${svc}.`)).toBe(true);
    }
  });

  it('labels delays', () => {
    expect(RETRY_DELAYS_MS.map(delayLabel)).toEqual(['1s', '5s', '30s', '2m', '10m']);
  });
});

describe('retry disposition', () => {
  it('climbs the ladder then dead-letters', () => {
    expect(nextDisposition(0)).toEqual({ action: 'retry', delayMs: 1000, nextCount: 1 });
    expect(nextDisposition(3)).toEqual({ action: 'retry', delayMs: 120000, nextCount: 4 });
    expect(nextDisposition(4)).toEqual({ action: 'retry', delayMs: 600000, nextCount: 5 });
    expect(nextDisposition(5)).toEqual({ action: 'dead-letter' });
    expect(nextDisposition(99)).toEqual({ action: 'dead-letter' });
  });
});

describe('outbox retry delay', () => {
  it('doubles and is capped at 60s', () => {
    expect(outboxRetryDelayMs(1)).toBe(1000);
    expect(outboxRetryDelayMs(2)).toBe(2000);
    expect(outboxRetryDelayMs(3)).toBe(4000);
    expect(outboxRetryDelayMs(30)).toBe(60000);
  });
});
