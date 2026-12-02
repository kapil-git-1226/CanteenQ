import { randomUUID } from 'node:crypto';
import { COMMAND_ROUTING_KEYS, EXCHANGES, QUEUES, type Message } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  OutboxRelay,
  declareTopology,
  publishConfirmed,
  startConsumer,
  type RunningConsumer,
} from '@canteenq/messaging';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outboxCollection } from '../../services/order-service/src/db/collections.js';
import {
  SAGA_REPLY_KEYS,
  startSagaRepliesConsumer,
} from '../../services/order-service/src/events/consumers/saga-replies.consumer.js';
import { OrderModel } from '../../services/order-service/src/models/order.model.js';
import { SagaModel } from '../../services/order-service/src/models/saga.model.js';
import { rabbitAdminUrl } from './helpers/env.js';
import {
  cleanupOrderDb,
  connectOrderDb,
  fakeSlot,
  makeOrderHarness,
  outletId,
  pollAsync,
  run,
  sleep,
  userId,
  waitFor,
  type OrderHarness,
} from './helpers/order.js';

const logger = createLogger({ service: 'order-service', level: 'silent' });
const OUT = outletId('msg');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();
const spyQueue = `test.order.commands.${run}`;

let h: OrderHarness;
let conn: BrokerConnection;
let relay: OutboxRelay;
let replies: RunningConsumer | undefined;
let spy: RunningConsumer | undefined;
const seen: Message[] = [];

beforeAll(async () => {
  await connectOrderDb();
  h = await makeOrderHarness({ fixedNow: new Date() });
  h.slots.set(
    slotId,
    fakeSlot(slotId, OUT, { bookingClosesAt: new Date(Date.now() + 3_600_000).toISOString() }),
  );
  conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
  conn.onReady(async (c) => {
    const ch = await c.createChannel();
    try {
      await declareTopology(ch, [
        {
          name: QUEUES.orderEvents,
          bindings: SAGA_REPLY_KEYS.map((k) => ({ exchange: EXCHANGES.events, routingKey: k })),
        },
        {
          name: spyQueue,
          bindings: Object.values(COMMAND_ROUTING_KEYS).map((k) => ({
            exchange: EXCHANGES.commands,
            routingKey: k,
          })),
        },
      ]);
      await ch.purgeQueue(QUEUES.orderEvents);
    } finally {
      await ch.close();
    }
    await replies?.stop();
    replies = await startSagaRepliesConsumer(c, { saga: h.services.saga, logger });
    await spy?.stop();
    spy = await startConsumer(c, {
      queue: spyQueue,
      logger,
      handler: async (m) => {
        seen.push(m);
      },
    });
  });
  await conn.start();
  relay = new OutboxRelay({
    collection: outboxCollection(),
    connection: conn,
    logger,
    intervalMs: 100,
  });
  relay.start();
});

afterAll(async () => {
  await replies?.stop();
  await spy?.stop();
  await relay?.stop();
  await conn?.close();
  await cleanupOrderDb();
});

function reply(
  type: string,
  orderId: string,
  payload: Record<string, unknown>,
  messageId = randomUUID(),
) {
  const message = {
    messageId,
    kind: 'event',
    type,
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'slot-service',
    correlationId: orderId,
    aggregateId: orderId,
    aggregateVersion: 1,
    payload: { orderId, ...payload },
  } as Message;
  return publishConfirmed(conn, message, { exchange: EXCHANGES.events, routingKey: type });
}

const commandTypes = (orderId: string) =>
  seen.filter((m) => m.correlationId === orderId).map((m) => m.type);

async function checkout(): Promise<string> {
  const auth = await h.bearer('student', userId('msg'));
  const res = await request(h.app)
    .post('/api/v1/orders')
    .set('Authorization', auth)
    .set('Idempotency-Key', randomUUID())
    .send({
      outletId: OUT,
      slotId,
      items: [{ menuItemId: 'm1', qty: 1 }],
      paymentMethod: 'PAY_AT_COUNTER',
    });
  expect(res.status).toBe(202);
  return res.body.data.orderId as string;
}

describe('order messaging over the real broker', () => {
  it('relays slot.reserve, then advances on slot.reserved and ignores a redelivered reply', async () => {
    const id = await checkout();
    await waitFor(() => (commandTypes(id).includes('slot.reserve') ? true : undefined));
    const messageId = randomUUID();
    const body = {
      reservationId: 'r1',
      slotId,
      outletId: OUT,
      serviceDate: '2030-06-10',
      startsAt: new Date().toISOString(),
      endsAt: new Date().toISOString(),
      state: 'HELD',
      expiresAt: new Date().toISOString(),
    };
    await reply('slot.reserved', id, body, messageId);
    await reply('slot.reserved', id, body, messageId);
    await waitFor(() => (commandTypes(id).includes('inventory.reserve') ? true : undefined));
    await sleep(500);
    expect(commandTypes(id).filter((t) => t === 'inventory.reserve')).toHaveLength(1);
  });

  it('compensates through the broker after a slot.reservation_failed reply', async () => {
    const id = await checkout();
    await waitFor(() => (commandTypes(id).includes('slot.reserve') ? true : undefined));
    await reply('slot.reservation_failed', id, { reasonCode: 'SLOT_FULL', message: 'full' });
    await waitFor(() =>
      commandTypes(id).includes('slot.release') && commandTypes(id).includes('inventory.release')
        ? true
        : undefined,
    );
    await reply('slot.released', id, { reservationId: 'r', state: 'RELEASED' });
    // Replies for one saga are applied one at a time; sending the second only after the first has
    // landed keeps this test off the (correct, but slow) write-conflict retry path.
    await pollAsync(async () => {
      const s = await SagaModel.findOne({ orderId: id }).lean();
      return s?.flags.slotReleased ? s : null;
    });
    await reply('inventory.released', id, { reservationId: 'r', state: 'RELEASED' });
    const failed = await pollAsync(async () => {
      const o = await OrderModel.findById(id).lean();
      return o?.status === 'FAILED' ? o : null;
    });
    expect(failed.failureReason).toBe('SLOT_FULL');
  });
});
