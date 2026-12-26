import { EXCHANGES, RETRY_DELAYS_MS, parseMessage, type Message } from '@canteenq/contracts';
import type { Logger } from '@canteenq/logger';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { BrokerConnection } from './connection.js';
import { metrics } from './metrics.js';
import { retryQueueName } from './topology.js';
import { traceDelivery } from './tracing.js';

export const RETRY_COUNT_HEADER = 'x-retry-count';

export type MessageHandler = (message: Message, raw: ConsumeMessage) => Promise<void>;

export type Disposition =
  { action: 'retry'; delayMs: number; nextCount: number } | { action: 'dead-letter' };

/**
 * Decide what happens to a failed delivery. Transient failures climb the delay ladder
 * (1s, 5s, 30s, 2min, 10min); once exhausted the message goes to the DLQ. Never requeues forever.
 */
export function nextDisposition(retryCount: number): Disposition {
  const delayMs = RETRY_DELAYS_MS[retryCount];
  if (delayMs === undefined) return { action: 'dead-letter' };
  return { action: 'retry', delayMs, nextCount: retryCount + 1 };
}

/**
 * Spread retries so a burst of failures does not return in one wave. The result is between 80% and
 * 100% of the ladder delay: never longer than the retry queue's own TTL, which stays the upper
 * bound (per-message expiry can only shorten it).
 */
export function jitteredDelayMs(delayMs: number, random: () => number = Math.random): number {
  return Math.max(1, Math.round(delayMs * (0.8 + 0.2 * random())));
}

function readRetryCount(msg: ConsumeMessage): number {
  const v = msg.properties.headers?.[RETRY_COUNT_HEADER];
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
}

/** Publish on a confirm channel and wait for the broker confirm (needed before acking the original). */
export function confirmedPublish(
  channel: Channel & {
    publish: (e: string, k: string, c: Buffer, o: object, cb: (err: unknown) => void) => boolean;
  },
  exchange: string,
  key: string,
  body: Buffer,
  props: object,
): Promise<void> {
  return new Promise((resolve, reject) => {
    channel.publish(exchange, key, body, { persistent: true, ...props }, (err) =>
      err ? reject(err instanceof Error ? err : new Error('nack')) : resolve(),
    );
  });
}

/** Requeue; if the channel is already closed the broker redelivers unacked messages itself. */
function safeNack(channel: Channel, msg: ConsumeMessage): void {
  try {
    channel.nack(msg, false, true);
  } catch {
    /* channel closed: the unacked delivery returns to the queue automatically */
  }
}

export interface ConsumerOptions {
  queue: string;
  handler: MessageHandler;
  logger: Logger;
  prefetch?: number;
}

export interface RunningConsumer {
  stop: () => Promise<void>;
}

/**
 * Start a consumer with manual ack. Success acks after the handler returns (the handler must have
 * committed durably). Invalid contracts go straight to the DLQ; other failures use the retry ladder.
 * Retry/DLQ publishes are confirmed before the original delivery is acked.
 */
export async function startConsumer(
  conn: BrokerConnection,
  options: ConsumerOptions,
): Promise<RunningConsumer> {
  const channel = await conn.createConfirmChannel();
  await channel.prefetch(options.prefetch ?? 10);
  const log = options.logger;

  const route = async (
    msg: ConsumeMessage,
    exchange: string,
    key: string,
    count: number,
    expirationMs?: number,
  ) => {
    await confirmedPublish(channel as never, exchange, key, msg.content, {
      contentType: msg.properties.contentType,
      messageId: msg.properties.messageId,
      type: msg.properties.type,
      correlationId: msg.properties.correlationId,
      headers: { ...msg.properties.headers, [RETRY_COUNT_HEADER]: count },
      ...(expirationMs === undefined ? {} : { expiration: String(expirationMs) }),
    });
  };
  const tally = (result: string) =>
    metrics.inc('messaging_consumed_total', { queue: options.queue, result });

  const { consumerTag } = await channel.consume(options.queue, (msg) => {
    if (!msg) return;
    void (async () => {
      const count = readRetryCount(msg);
      let parsed: Message;
      try {
        parsed = parseMessage(JSON.parse(msg.content.toString('utf8')));
      } catch (err) {
        log.error(
          { queue: options.queue, err: (err as Error).message },
          'invalid contract, dead-lettering',
        );
        try {
          await route(msg, EXCHANGES.dlx, options.queue, count);
          channel.ack(msg);
          tally('invalid_dead_letter');
        } catch {
          safeNack(channel, msg);
        }
        return;
      }
      try {
        await traceDelivery('process', parsed.type, msg.properties.headers?.['traceparent'], () =>
          options.handler(parsed, msg),
        );
        channel.ack(msg);
        tally('ok');
      } catch (err) {
        const d = nextDisposition(count);
        log.warn(
          {
            queue: options.queue,
            messageId: parsed.messageId,
            retryCount: count,
            action: d.action,
            err: (err as Error).message,
          },
          'handler failed',
        );
        try {
          if (d.action === 'retry') {
            await route(
              msg,
              EXCHANGES.retry,
              retryQueueName(options.queue, d.delayMs),
              d.nextCount,
              jitteredDelayMs(d.delayMs),
            );
            tally('retry');
          } else {
            await route(msg, EXCHANGES.dlx, options.queue, count);
            tally('dead_letter');
          }
          channel.ack(msg);
        } catch {
          tally('requeued');
          // Could not durably reroute: requeue so the message is not lost.
          safeNack(channel, msg);
        }
      }
    })();
  });

  return {
    stop: async () => {
      await channel.cancel(consumerTag).catch(() => undefined);
      await channel.close().catch(() => undefined);
    },
  };
}
