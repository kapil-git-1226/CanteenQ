import type { Message } from '@canteenq/contracts';
import type { ConfirmChannel } from 'amqplib';
import type { BrokerConnection } from './connection.js';

export class UnroutableMessageError extends Error {
  constructor(
    public readonly exchange: string,
    public readonly routingKey: string,
  ) {
    super(`message unroutable: exchange=${exchange} routingKey=${routingKey}`);
    this.name = 'UnroutableMessageError';
  }
}

export interface PublishOptions {
  exchange: string;
  routingKey: string;
  headers?: Record<string, string | number>;
}

const returnListenerInstalled = new WeakSet<ConfirmChannel>();
const returned = new WeakMap<ConfirmChannel, Set<string>>();

function trackReturns(channel: ConfirmChannel): Set<string> {
  let set = returned.get(channel);
  if (!set) {
    set = new Set();
    returned.set(channel, set);
  }
  if (!returnListenerInstalled.has(channel)) {
    returnListenerInstalled.add(channel);
    channel.on('return', (msg) => {
      const id = msg.properties.messageId as string | undefined;
      if (id) set.add(id);
    });
  }
  return set;
}

/**
 * Publish a persistent, mandatory message and resolve only after the broker confirms it. Rejects
 * with `UnroutableMessageError` if no queue received it, and with the broker error on nack.
 */
export async function publishConfirmed(
  conn: BrokerConnection,
  message: Message,
  options: PublishOptions,
): Promise<void> {
  const channel = conn.getPublishChannel();
  const returns = trackReturns(channel);
  const body = Buffer.from(JSON.stringify(message));
  await new Promise<void>((resolve, reject) => {
    channel.publish(
      options.exchange,
      options.routingKey,
      body,
      {
        persistent: true,
        mandatory: true,
        contentType: 'application/json',
        messageId: message.messageId,
        type: message.type,
        timestamp: Date.now(),
        correlationId: message.correlationId,
        headers: options.headers,
      },
      (err) => {
        if (err) return reject(err instanceof Error ? err : new Error('publish nacked'));
        if (returns.delete(message.messageId)) {
          return reject(new UnroutableMessageError(options.exchange, options.routingKey));
        }
        resolve();
      },
    );
  });
}
