import { randomUUID } from 'node:crypto';
import { EXCHANGES, type Message } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  declareTopology,
  dlqDepth,
  dlqName,
  listDlq,
  metrics,
  replayDlq,
  startConsumer,
  type ReplayAudit,
  type RunningConsumer,
} from '@canteenq/messaging';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rabbitAdminUrl, runId } from './helpers/env.js';

const logger = createLogger({ service: 'dlq-test', level: 'silent' });
const queue = `test.dlq.${runId()}.v1`;
let conn: BrokerConnection;

const msg = (type = 'slot.reserve'): Message =>
  ({
    messageId: randomUUID(),
    kind: 'command',
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'order-service',
    correlationId: 'order-1',
    aggregateId: 'order-1',
    aggregateVersion: 1,
    // A valid slot.reserve body: a consumer rejects invalid contracts instead of handling them.
    payload: {
      orderId: 'order-1',
      outletId: 'outlet-1',
      slotId: 'a'.repeat(24),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      operationId: 'order-1:slot-reserve',
    },
  }) as Message;

/** Put a message in the DLQ the way the consumer does after the ladder is exhausted. */
async function deadLetter(m: Message, retryCount = 5): Promise<void> {
  const ch = await conn.createConfirmChannel();
  await new Promise<void>((resolve, reject) => {
    ch.publish(
      EXCHANGES.dlx,
      queue,
      Buffer.from(JSON.stringify(m)),
      {
        persistent: true,
        messageId: m.messageId,
        type: m.type,
        correlationId: m.correlationId,
        contentType: 'application/json',
        headers: { 'x-retry-count': retryCount },
      },
      (err) => (err ? reject(new Error('nack')) : resolve()),
    );
  });
  await ch.close();
}

async function drain(q: string): Promise<void> {
  const ch = await conn.createChannel();
  await ch.purgeQueue(q);
  await ch.close();
}

beforeAll(async () => {
  conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
  conn.onReady(async (c) => {
    const ch = await c.createChannel();
    await declareTopology(ch, [{ name: queue }]);
    await ch.purgeQueue(queue);
    await ch.purgeQueue(dlqName(queue));
    await ch.close();
  });
  await conn.start();
});

afterAll(async () => {
  const ch = await conn.createChannel();
  await ch.deleteQueue(queue);
  await ch.deleteQueue(dlqName(queue));
  await ch.close();
  await conn.close();
});

describe('DLQ listing and replay', () => {
  it('lists dead letters without removing them', async () => {
    await drain(dlqName(queue));
    const a = msg();
    await deadLetter(a, 5);
    await new Promise((r) => setTimeout(r, 200));
    const rows = await listDlq(conn, queue);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ messageId: a.messageId, type: 'slot.reserve', retryCount: 5 });
    expect(await dlqDepth(conn, queue)).toBe(1);
    expect(metrics.gauge('dlq_depth', { queue })).toBe(1);
    await drain(dlqName(queue));
  });

  it('replays with the same message id, a reset retry count, a replay count and an audit entry', async () => {
    await drain(queue);
    await drain(dlqName(queue));
    const a = msg();
    await deadLetter(a, 5);
    await new Promise((r) => setTimeout(r, 200));

    const audits: ReplayAudit[] = [];
    const result = await replayDlq(conn, {
      queue,
      actor: 'ops@example.test',
      audit: async (e) => {
        audits.push(e);
      },
    });
    expect(result).toMatchObject({ failed: 0, kept: 0 });
    expect(result.replayed).toHaveLength(1);
    expect(audits).toEqual(result.replayed);
    expect(audits[0]).toMatchObject({
      queue,
      messageId: a.messageId,
      actor: 'ops@example.test',
      previousRetryCount: 5,
      replayCount: 1,
    });
    expect(await dlqDepth(conn, queue)).toBe(0);

    // The message is back on the main queue, under its original id.
    const seen: { m: Message; retry: unknown; replays: unknown; by: unknown }[] = [];
    const consumer: RunningConsumer = await startConsumer(conn, {
      queue,
      logger,
      handler: async (m, raw) => {
        seen.push({
          m,
          retry: raw.properties.headers?.['x-retry-count'],
          replays: raw.properties.headers?.['x-replay-count'],
          by: raw.properties.headers?.['x-replayed-by'],
        });
      },
    });
    for (let i = 0; i < 50 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    await consumer.stop();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.m.messageId).toBe(a.messageId);
    expect(seen[0]).toMatchObject({ retry: 0, replays: 1, by: 'ops@example.test' });
  });

  it('replays only the requested message and leaves the others in the DLQ', async () => {
    await drain(queue);
    await drain(dlqName(queue));
    const keep = msg();
    const send = msg();
    await deadLetter(keep);
    await deadLetter(send);
    await new Promise((r) => setTimeout(r, 200));

    const result = await replayDlq(conn, {
      queue,
      actor: 'ops',
      messageId: send.messageId,
      audit: async () => undefined,
    });
    expect(result.replayed.map((r) => r.messageId)).toEqual([send.messageId]);
    expect(result.kept).toBe(1);
    const left = await listDlq(conn, queue);
    expect(left.map((r) => r.messageId)).toEqual([keep.messageId]);
    await drain(queue);
    await drain(dlqName(queue));
  });

  it('keeps the dead letter when the audit entry cannot be written', async () => {
    await drain(queue);
    await drain(dlqName(queue));
    const a = msg();
    await deadLetter(a);
    await new Promise((r) => setTimeout(r, 200));
    const result = await replayDlq(conn, {
      queue,
      actor: 'ops',
      audit: async () => {
        throw new Error('audit store down');
      },
    });
    expect(result).toMatchObject({ failed: 1, kept: 1 });
    expect(result.replayed).toHaveLength(0);
    // Not lost: still in the DLQ, so a later replay can try again.
    expect((await listDlq(conn, queue)).map((r) => r.messageId)).toEqual([a.messageId]);
    await drain(queue);
    await drain(dlqName(queue));
  });
});
