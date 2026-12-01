import { EXCHANGES, RETRY_DELAYS_MS } from '@canteenq/contracts';
import type { Channel } from 'amqplib';

export interface QueueSpec {
  name: string;
  /** Bindings from the events (topic) or commands (direct) exchange. */
  bindings?: { exchange: string; routingKey: string }[];
}

export interface ExchangeDecl {
  name: string;
  type: 'topic' | 'direct';
}
export interface QueueDecl {
  name: string;
  args: Record<string, string | number>;
}
export interface BindingDecl {
  queue: string;
  exchange: string;
  routingKey: string;
}
export interface TopologyDescription {
  exchanges: ExchangeDecl[];
  queues: QueueDecl[];
  bindings: BindingDecl[];
}

export function delayLabel(ms: number): string {
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  return `${ms / 1000}s`;
}

export function retryQueueName(queue: string, ms: number): string {
  return `${queue}.retry.${delayLabel(ms)}`;
}

export function dlqName(queue: string): string {
  return `${queue}.dlq`;
}

export const EXCHANGE_DECLS: ExchangeDecl[] = [
  { name: EXCHANGES.events, type: 'topic' },
  { name: EXCHANGES.commands, type: 'direct' },
  { name: EXCHANGES.retry, type: 'direct' },
  { name: EXCHANGES.dlx, type: 'direct' },
];

/**
 * Pure description of the topology (unit-testable without a broker).
 *
 *  main queue --nack/reject--> dlx (key=queue) --> `<queue>.dlq`
 *  consumer retry --> retry exchange (key=`<queue>.retry.<delay>`) --> TTL queue
 *  TTL queue --expires--> retry exchange (key=queue) --> main queue
 */
export function describeTopology(specs: QueueSpec[]): TopologyDescription {
  const queues: QueueDecl[] = [];
  const bindings: BindingDecl[] = [];
  for (const spec of specs) {
    queues.push({
      name: spec.name,
      args: { 'x-dead-letter-exchange': EXCHANGES.dlx, 'x-dead-letter-routing-key': spec.name },
    });
    bindings.push({ queue: spec.name, exchange: EXCHANGES.retry, routingKey: spec.name });
    for (const b of spec.bindings ?? []) {
      bindings.push({ queue: spec.name, exchange: b.exchange, routingKey: b.routingKey });
    }
    for (const delay of RETRY_DELAYS_MS) {
      const rq = retryQueueName(spec.name, delay);
      queues.push({
        name: rq,
        args: {
          'x-message-ttl': delay,
          'x-dead-letter-exchange': EXCHANGES.retry,
          'x-dead-letter-routing-key': spec.name,
        },
      });
      bindings.push({ queue: rq, exchange: EXCHANGES.retry, routingKey: rq });
    }
    queues.push({ name: dlqName(spec.name), args: {} });
    bindings.push({ queue: dlqName(spec.name), exchange: EXCHANGES.dlx, routingKey: spec.name });
  }
  return { exchanges: EXCHANGE_DECLS, queues, bindings };
}

/** Idempotently declare the topology. Every entity is durable. */
export async function declareTopology(channel: Channel, specs: QueueSpec[]): Promise<void> {
  const t = describeTopology(specs);
  for (const e of t.exchanges) await channel.assertExchange(e.name, e.type, { durable: true });
  for (const q of t.queues) await channel.assertQueue(q.name, { durable: true, arguments: q.args });
  for (const b of t.bindings) await channel.bindQueue(b.queue, b.exchange, b.routingKey);
}
