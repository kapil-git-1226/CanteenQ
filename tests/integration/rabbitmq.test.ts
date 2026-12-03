import { randomUUID } from 'node:crypto';
import { EXCHANGES, SERVICE_QUEUES, type Message } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  UnroutableMessageError,
  declareTopology,
  dlqName,
  publishConfirmed,
  retryQueueName,
  startConsumer,
  type RunningConsumer,
} from '@canteenq/messaging';
import { connect } from 'amqplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rabbitAdminUrl, rabbitServiceUrl, rabbitUrl, runId, smokeMessage } from './helpers/env.js';

const logger = createLogger({ service: 'itest', level: 'silent' });
const run = runId();
const queue = `phase0test${run}.events.v1`;
const routingKey = `system.smoke.${run}`;

function waitFor<T>(predicate: () => T | undefined, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = predicate();
      if (v !== undefined) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
      setTimeout(tick, 50);
    };
    tick();
  });
}

describe('broker publish / consume / ack / retry / DLQ', () => {
  let conn: BrokerConnection;
  let consumer: RunningConsumer | undefined;
  const received: { msg: Message; retryCount: unknown }[] = [];
  let failuresLeft = 0;

  beforeAll(async () => {
    conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
    conn.onReady(async (c) => {
      const ch = await c.createChannel();
      await declareTopology(ch, [
        { name: queue, bindings: [{ exchange: EXCHANGES.events, routingKey }] },
      ]);
      await ch.close();
    });
    await conn.start();
    consumer = await startConsumer(conn, {
      queue,
      logger,
      handler: async (msg, raw) => {
        if (failuresLeft > 0) {
          failuresLeft--;
          throw new Error('transient failure');
        }
        received.push({ msg, retryCount: raw.properties.headers?.['x-retry-count'] });
      },
    });
  });

  afterAll(async () => {
    await consumer?.stop();
    const ch = await conn.createChannel();
    const names = [
      queue,
      dlqName(queue),
      ...[1000, 5000, 30000, 120000, 600000].map((d) => retryQueueName(queue, d)),
    ];
    for (const n of names) await ch.deleteQueue(n).catch(() => undefined);
    await conn.close();
  });

  it('publishes with confirm, consumes and acks (queue drains)', async () => {
    const msg = smokeMessage('hello');
    await publishConfirmed(conn, msg, { exchange: EXCHANGES.events, routingKey });
    const got = await waitFor(() => received.find((r) => r.msg.messageId === msg.messageId));
    expect(got.msg.payload).toEqual({ note: 'hello' });

    const ch = await conn.createChannel();
    await waitFor(() => undefined, 300).catch(() => undefined);
    const q = await ch.checkQueue(queue);
    expect(q.messageCount).toBe(0);
    await ch.close();
  });

  it('rejects an unroutable publish instead of silently dropping it', async () => {
    await expect(
      publishConfirmed(conn, smokeMessage('lost'), {
        exchange: EXCHANGES.events,
        routingKey: `nobody.${run}`,
      }),
    ).rejects.toBeInstanceOf(UnroutableMessageError);
  });

  it('a transient handler failure goes through the 1s retry queue and is redelivered', async () => {
    failuresLeft = 1;
    const msg = smokeMessage('retry-me');
    const started = Date.now();
    await publishConfirmed(conn, msg, { exchange: EXCHANGES.events, routingKey });
    const got = await waitFor(
      () => received.find((r) => r.msg.messageId === msg.messageId),
      20_000,
    );
    expect(got.retryCount).toBe(1);
    // The 1s step is jittered to 80% to 100%, so at least 800ms (less a little timer slack).
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
  });

  it('an invalid contract is dead-lettered to the DLQ, not retried forever', async () => {
    conn
      .getPublishChannel()
      .publish(EXCHANGES.events, routingKey, Buffer.from('{"not":"a message"}'), {
        persistent: true,
        contentType: 'application/json',
      });
    const ch = await conn.createChannel();
    let count = 0;
    for (let i = 0; i < 100 && count < 1; i++) {
      count = (await ch.checkQueue(dlqName(queue))).messageCount;
      if (count < 1) await new Promise((r) => setTimeout(r, 100));
    }
    expect(count).toBe(1);
    // The poison message is not redelivered: the main queue stays empty.
    expect((await ch.checkQueue(queue)).messageCount).toBe(0);
    await ch.close();
  });
});

describe('least-privilege broker users', () => {
  it('every service user can declare its own topology on the canteenq vhost', async () => {
    for (const [svc, queues] of Object.entries(SERVICE_QUEUES)) {
      const c = new BrokerConnection({ url: rabbitServiceUrl(svc), logger });
      await c.start();
      const ch = await c.createChannel();
      await declareTopology(
        ch,
        queues.map((name) => ({ name })),
      );
      for (const q of queues) {
        expect((await ch.checkQueue(q)).queue).toBe(q);
        expect((await ch.checkQueue(dlqName(q))).queue).toBe(dlqName(q));
      }
      await ch.close();
      await c.close();
    }
  });

  it('the order service cannot touch another service queue', async () => {
    const model = await connect(rabbitServiceUrl('order'));
    const ch = await model.createChannel();
    ch.on('error', () => undefined);
    await expect(ch.assertQueue('slot.commands.v1', { durable: true })).rejects.toThrow(
      /ACCESS_REFUSED|access to queue/i,
    );
    await model.close().catch(() => undefined);
  });

  it('rejects bad credentials', async () => {
    await expect(connect(rabbitUrl('auth_svc', randomUUID()))).rejects.toThrow();
  });

  it('service users cannot use the default vhost', async () => {
    const url = rabbitServiceUrl('auth').replace(/\/[^/]*$/, '/');
    await expect(connect(url)).rejects.toThrow();
  });
});
