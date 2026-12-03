import { EXCHANGES } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  OutboxRelay,
  declareTopology,
  dlqName,
  enqueueOutbox,
  ensureInboxIndexes,
  ensureOutboxIndexes,
  inboxCollection,
  leaseDue,
  outboxCollection,
  processOnce,
  publishConfirmed,
  retryQueueName,
  startConsumer,
  type RunningConsumer,
} from '@canteenq/messaging';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbNameOf, mongoUri, rabbitAdminUrl, runId, smokeMessage } from './helpers/env.js';

const logger = createLogger({ service: 'itest', level: 'silent' });
const run = runId();
const queue = `phase0pipe${run}.events.v1`;
const routingKey = `system.smoke.pipe.${run}`;
const route = { exchange: EXCHANGES.events, routingKey };

const until = async (fn: () => Promise<boolean> | boolean, ms = 15_000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
};

describe('outbox -> broker -> consumer inbox (at-least-once, effectively once)', () => {
  let mongo: MongoClient;
  let conn: BrokerConnection;
  let consumer: RunningConsumer;

  beforeAll(async () => {
    mongo = new MongoClient(mongoUri('order'));
    await mongo.connect();
    conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
    conn.onReady(async (c) => {
      const ch = await c.createChannel();
      await declareTopology(ch, [{ name: queue, bindings: [route] }]);
      await ch.close();
    });
    await conn.start();
  });

  afterAll(async () => {
    await consumer?.stop();
    const db = mongo.db(dbNameOf('order'));
    for (const n of [`pipe_outbox_${run}`, `pipe_inbox_${run}`, `pipe_domain_${run}`]) {
      await db
        .collection(n)
        .drop()
        .catch(() => undefined);
    }
    const ch = await conn.createChannel();
    for (const n of [
      queue,
      dlqName(queue),
      ...[1000, 5000, 30000, 120000, 600000].map((d) => retryQueueName(queue, d)),
    ]) {
      await ch.deleteQueue(n).catch(() => undefined);
    }
    await conn.close();
    await mongo.close();
  });

  it('relay publishes pending outbox records and marks them only after the broker confirm', async () => {
    const db = mongo.db(dbNameOf('order'));
    const outbox = outboxCollection(db, `pipe_outbox_${run}`);
    await ensureOutboxIndexes(outbox);
    const inbox = inboxCollection(db, `pipe_inbox_${run}`);
    await ensureInboxIndexes(inbox);
    const domain = db.collection(`pipe_domain_${run}`);

    const handled: string[] = [];
    consumer = await startConsumer(conn, {
      queue,
      logger,
      handler: async (msg) => {
        const out = await processOnce(
          mongo,
          inbox,
          'pipe-consumer',
          msg.messageId,
          async (session) => {
            await domain.insertOne({ messageId: msg.messageId }, { session });
          },
        );
        if (!out.duplicate) handled.push(msg.messageId);
      },
    });

    const msg = smokeMessage('pipeline');
    await enqueueOutbox(outbox, msg, route);
    const relay = new OutboxRelay({ collection: outbox, connection: conn, logger });
    expect(await relay.tick()).toBe(1);

    await until(() => handled.includes(msg.messageId));
    expect((await outbox.findOne({ eventId: msg.messageId }))?.state).toBe('PUBLISHED');
    expect(await domain.countDocuments({ messageId: msg.messageId })).toBe(1);
  });

  it('crash after publish but before marking sent produces a duplicate that the inbox absorbs', async () => {
    const db = mongo.db(dbNameOf('order'));
    const outbox = outboxCollection(db, `pipe_outbox_${run}`);
    const domain = db.collection(`pipe_domain_${run}`);
    const msg = smokeMessage('crash-after-publish');

    await enqueueOutbox(outbox, msg, route);
    // Worker A leases and publishes, then "crashes" before markPublished.
    const [leased] = await leaseDue(outbox, new Date(), 1, 200);
    expect(leased?.eventId).toBe(msg.messageId);
    await publishConfirmed(conn, leased!.payload, route);
    expect((await outbox.findOne({ eventId: msg.messageId }))?.state).toBe('PENDING');

    // After the lease expires, worker B publishes the same message again and marks it sent.
    await new Promise((r) => setTimeout(r, 300));
    const relay = new OutboxRelay({ collection: outbox, connection: conn, logger });
    expect(await relay.tick()).toBe(1);

    await until(
      async () =>
        (await db.collection('pipe_inbox_' + run).countDocuments({ messageId: msg.messageId })) ===
        1,
    );
    await new Promise((r) => setTimeout(r, 1_000)); // allow the duplicate delivery to arrive
    expect(await domain.countDocuments({ messageId: msg.messageId })).toBe(1);
    expect((await outbox.findOne({ eventId: msg.messageId }))?.state).toBe('PUBLISHED');
  });

  it('broker unavailable at publish time leaves the record PENDING with backoff', async () => {
    const db = mongo.db(dbNameOf('order'));
    const outbox = outboxCollection(db, `pipe_outbox_${run}`);
    const msg = smokeMessage('unroutable');
    // A command nobody owns is a failure that must be retried. (An unroutable *event* is not: the
    // relay marks it sent because no consumer has subscribed yet. See the fault-injection suite.)
    await enqueueOutbox(outbox, msg, { exchange: EXCHANGES.commands, routingKey: `nobody.${run}` });
    const relay = new OutboxRelay({ collection: outbox, connection: conn, logger });
    expect(await relay.tick()).toBe(0);
    const rec = await outbox.findOne({ eventId: msg.messageId });
    expect(rec?.state).toBe('PENDING');
    expect(rec?.attempts).toBe(1);
    expect(rec?.lastError).toMatch(/unroutable/);
    expect(rec!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });
});
