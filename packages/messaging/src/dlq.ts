import { EXCHANGES } from '@canteenq/contracts';
import type { GetMessage } from 'amqplib';
import type { BrokerConnection } from './connection.js';
import { RETRY_COUNT_HEADER, confirmedPublish } from './consumer.js';
import { metrics } from './metrics.js';
import { dlqName } from './topology.js';

export const REPLAY_COUNT_HEADER = 'x-replay-count';

export interface DlqMessageSummary {
  messageId: string | undefined;
  type: string | undefined;
  correlationId: string | undefined;
  retryCount: number;
  replayCount: number;
  bytes: number;
}

/** One audit entry per replayed message. The message id is the original one, never a new one. */
export interface ReplayAudit {
  queue: string;
  messageId: string;
  type: string | undefined;
  correlationId: string | undefined;
  previousRetryCount: number;
  replayCount: number;
  actor: string;
  replayedAt: Date;
}

export interface ReplayOptions {
  /** The main queue whose DLQ is replayed (for example `slot.commands.v1`). */
  queue: string;
  /** Who asked for the replay; recorded in the audit entry. */
  actor: string;
  /** Replay only this message; every other DLQ message stays where it is. */
  messageId?: string;
  /** Most messages looked at in one run. */
  limit?: number;
  /** Called after the broker confirmed the republish and before the DLQ copy is removed. */
  audit: (entry: ReplayAudit) => Promise<void>;
  clock?: () => Date;
}

export interface ReplayResult {
  replayed: ReplayAudit[];
  /** Messages left in the DLQ (filtered out, or the republish failed). */
  kept: number;
  failed: number;
}

const num = (v: unknown): number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;

const summarize = (m: GetMessage): DlqMessageSummary => ({
  messageId: m.properties.messageId as string | undefined,
  type: m.properties.type as string | undefined,
  correlationId: m.properties.correlationId as string | undefined,
  retryCount: num(m.properties.headers?.[RETRY_COUNT_HEADER]),
  replayCount: num(m.properties.headers?.[REPLAY_COUNT_HEADER]),
  bytes: m.content.length,
});

/** Number of messages waiting in the queue's DLQ. */
export async function dlqDepth(conn: BrokerConnection, queue: string): Promise<number> {
  const ch = await conn.createChannel();
  try {
    const depth = (await ch.checkQueue(dlqName(queue))).messageCount;
    metrics.set('dlq_depth', depth, { queue });
    return depth;
  } finally {
    await ch.close().catch(() => undefined);
  }
}

/** Look at the DLQ without changing it: messages are read and put back. */
export async function listDlq(
  conn: BrokerConnection,
  queue: string,
  limit = 50,
): Promise<DlqMessageSummary[]> {
  const ch = await conn.createChannel();
  try {
    const out: DlqMessageSummary[] = [];
    const held: GetMessage[] = [];
    for (let i = 0; i < limit; i++) {
      const m = await ch.get(dlqName(queue), { noAck: false });
      if (!m) break;
      held.push(m);
      out.push(summarize(m));
    }
    for (const m of held) ch.nack(m, false, true);
    return out;
  } finally {
    await ch.close().catch(() => undefined);
  }
}

/**
 * Put dead-lettered messages back on their queue. Each one is republished with its original
 * `messageId` (so the consumer's inbox still recognises it), a reset retry count and an incremented
 * replay count. Order per message: confirmed republish, audit entry, then remove the DLQ copy. A
 * crash in between leaves the DLQ copy, so a message is never lost, only possibly delivered twice,
 * which the inbox absorbs. Never use this for payment side effects without checking them first.
 */
export async function replayDlq(conn: BrokerConnection, o: ReplayOptions): Promise<ReplayResult> {
  const ch = await conn.createConfirmChannel();
  const clock = o.clock ?? (() => new Date());
  const result: ReplayResult = { replayed: [], kept: 0, failed: 0 };
  try {
    const batch: GetMessage[] = [];
    for (let i = 0; i < (o.limit ?? 100); i++) {
      const m = await ch.get(dlqName(o.queue), { noAck: false });
      if (!m) break;
      batch.push(m);
    }
    for (const m of batch) {
      const id = m.properties.messageId as string | undefined;
      if (!id || (o.messageId !== undefined && id !== o.messageId)) {
        ch.nack(m, false, true);
        result.kept += 1;
        continue;
      }
      const previous = summarize(m);
      const replayedAt = clock();
      try {
        await confirmedPublish(ch as never, EXCHANGES.retry, o.queue, m.content, {
          contentType: m.properties.contentType,
          messageId: id,
          type: m.properties.type,
          correlationId: m.properties.correlationId,
          headers: {
            ...m.properties.headers,
            [RETRY_COUNT_HEADER]: 0,
            [REPLAY_COUNT_HEADER]: previous.replayCount + 1,
            'x-replayed-by': o.actor,
            'x-replayed-at': replayedAt.toISOString(),
          },
        });
        const entry: ReplayAudit = {
          queue: o.queue,
          messageId: id,
          type: previous.type,
          correlationId: previous.correlationId,
          previousRetryCount: previous.retryCount,
          replayCount: previous.replayCount + 1,
          actor: o.actor,
          replayedAt,
        };
        await o.audit(entry);
        ch.ack(m);
        result.replayed.push(entry);
        metrics.inc('dlq_replayed_total', { queue: o.queue });
      } catch {
        ch.nack(m, false, true);
        result.failed += 1;
        result.kept += 1;
      }
    }
    return result;
  } finally {
    await ch.close().catch(() => undefined);
  }
}
