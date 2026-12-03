import { randomUUID } from 'node:crypto';
import { COMMAND_ROUTING_KEYS, EXCHANGES, QUEUES, type Message } from '@canteenq/contracts';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  OutboxRelay,
  declareTopology,
  enqueueOutbox,
  leaseDue,
  markPublished,
  metrics,
  pendingCount,
  publishConfirmed,
} from '@canteenq/messaging';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outboxCollection } from '../../services/order-service/src/db/collections.js';
import { rabbitAdminUrl } from '../integration/helpers/env.js';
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
  type OrderHarness,
} from '../integration/helpers/order.js';

const logger = createLogger({ service: 'fault-test', level: 'silent' });
const OUT = outletId('obx');
const hex = () => [...Array(24)].map(() => Math.floor(Math.random() * 16).toString(16)).join('');
const slotId = hex();
const spyQueue = `test.fault.${run}`;
const SPY_KEY = 'fault.spy';

let h: OrderHarness;
let conn: BrokerConnection;
const seen: Message[] = [];
const outbox = () => outboxCollection();

const command = (orderId: string, key: string = SPY_KEY): Message =>
  ({
    messageId: randomUUID(),
    kind: 'command',
    type: 'slot.reserve',
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'order-service',
    correlationId: orderId,
    aggregateId: orderId,
    aggregateVersion: 1,
    payload: { orderId, routingKey: key },
  }) as unknown as Message;

beforeAll(async () => {
  await connectOrderDb();
  h = await makeOrderHarness();
  h.slots.set(slotId, fakeSlot(slotId, OUT));
  conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
  conn.onReady(async (c) => {
    const ch = await c.createChannel();
    await declareTopology(ch, [{ name: spyQueue }]);
    await ch.bindQueue(spyQueue, EXCHANGES.commands, SPY_KEY);
    await ch.bindQueue(spyQueue, EXCHANGES.commands, COMMAND_ROUTING_KEYS.slotReserve);
    await ch.purgeQueue(spyQueue);
    await ch.consume(
      spyQueue,
      (m) => {
        if (m) seen.push(JSON.parse(m.content.toString('utf8')) as Message);
      },
      { noAck: true },
    );
  });
  await conn.start();
});

afterAll(async () => {
  const ch = await conn.createChannel();
  await ch.deleteQueue(spyQueue);
  // The relays above published slot.reserve commands for orders that exist only in this test.
  await ch.purgeQueue(QUEUES.slotCommands);
  await ch.close();
  await conn.close();
  await outbox().deleteMany({ 'payload.payload.routingKey': { $regex: '^fault\\.' } });
  await cleanupOrderDb();
});

const copies = (correlationId: string) => seen.filter((m) => m.correlationId === correlationId);
const relayAt = (now: Date, connection: BrokerConnection = conn) =>
  new OutboxRelay({ collection: outbox(), connection, logger, clock: () => now, batchSize: 500 });

describe('service crash after the order was committed', () => {
  it('a new relay (the restarted service) sends the command that was stored but never sent', async () => {
    const auth = await h.bearer('student', userId('obx'));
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
    const id = res.body.data.orderId as string;
    expect((await h.commandsFor(id, 'slot.reserve'))[0]).toBeDefined();

    await relayAt(new Date()).tick();
    await pollAsync(async () => (copies(id).length > 0 ? true : null));
    expect(copies(id)).toHaveLength(1);
    const [rec] = await outbox().find({ 'payload.correlationId': id }).toArray();
    expect(rec!.state).toBe('PUBLISHED');
  });
});

describe('broker unavailable while publishing', () => {
  it('keeps the record pending when there is no broker connection', async () => {
    const id = `fault.down.${run}`;
    const msg = command(id);
    await enqueueOutbox(outbox(), msg, { exchange: EXCHANGES.commands, routingKey: SPY_KEY });
    const down = new BrokerConnection({ url: rabbitAdminUrl(), logger }); // never started
    expect(await relayAt(new Date(), down).tick()).toBe(0);
    const rec = await outbox().findOne({ eventId: msg.messageId });
    expect(rec).toMatchObject({ state: 'PENDING', attempts: 0 });
    expect(copies(id)).toHaveLength(0);

    // The broker is back: the same record is sent, and not before.
    await relayAt(new Date()).tick();
    await pollAsync(async () => (copies(id).length > 0 ? true : null));
    expect((await outbox().findOne({ eventId: msg.messageId }))!.state).toBe('PUBLISHED');
  });

  it('retries with backoff when the broker cannot route the message, then delivers it', async () => {
    const id = `fault.unroutable.${run}`;
    const key = `fault.late.${run}`;
    const msg = command(id, key);
    await enqueueOutbox(outbox(), msg, { exchange: EXCHANGES.commands, routingKey: key });
    const now = new Date();
    await relayAt(now).tick();
    const failed = await outbox().findOne({ eventId: msg.messageId });
    expect(failed).toMatchObject({ state: 'PENDING', attempts: 1 });
    expect(failed!.lastError).toMatch(/unroutable/);
    expect(failed!.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
    expect(metrics.counter('outbox_publish_failed_total')).toBeGreaterThan(0);

    // A consumer appears (queue bound); the retry after the backoff succeeds.
    const ch = await conn.createChannel();
    await ch.bindQueue(spyQueue, EXCHANGES.commands, key);
    await ch.close();
    await relayAt(new Date(now.getTime() + 5_000)).tick();
    await pollAsync(async () => (copies(id).length > 0 ? true : null));
    expect((await outbox().findOne({ eventId: msg.messageId }))!.state).toBe('PUBLISHED');
  });
});

describe('events nobody subscribes to', () => {
  it('are marked sent instead of being retried forever, so they never block admission', async () => {
    const msg = {
      ...command(`fault.event.${run}`),
      kind: 'event',
      type: 'order.confirmed',
    } as unknown as Message;
    await enqueueOutbox(outbox(), msg, {
      exchange: EXCHANGES.events,
      routingKey: `fault.nobody.${run}`,
    });
    await relayAt(new Date()).tick();
    const rec = await outbox().findOne({ eventId: msg.messageId });
    expect(rec).toMatchObject({ state: 'PUBLISHED', attempts: 0 });
    expect(metrics.counter('outbox_unrouted_events_total', { type: 'order.confirmed' })).toBe(1);
  });
});

describe('crash after publish, before the record is marked sent', () => {
  it('sends it again after the lease expires, with the same message id, and fences the old holder', async () => {
    const id = `fault.dup.${run}`;
    const msg = command(id);
    await enqueueOutbox(outbox(), msg, { exchange: EXCHANGES.commands, routingKey: SPY_KEY });
    const t0 = new Date();

    // First relay: leases and publishes, then "crashes" before markPublished.
    const [leased] = (await leaseDue(outbox(), t0, 500, 1_000)).filter(
      (r) => r.eventId === msg.messageId,
    );
    await publishConfirmed(conn, leased!.payload, {
      exchange: leased!.exchange,
      routingKey: leased!.routingKey,
    });
    await pollAsync(async () => (copies(id).length === 1 ? true : null));
    expect((await outbox().findOne({ eventId: msg.messageId }))!.state).toBe('PENDING');

    // The restarted relay takes over once the lease has expired and sends it again.
    await relayAt(new Date(t0.getTime() + 60_000)).tick();
    await pollAsync(async () => (copies(id).length === 2 ? true : null));
    expect(new Set(copies(id).map((m) => m.messageId)).size).toBe(1); // a duplicate, same id
    expect((await outbox().findOne({ eventId: msg.messageId }))!.state).toBe('PUBLISHED');

    // The crashed holder waking up late can no longer mark the record.
    expect(await markPublished(outbox(), leased!, new Date())).toBe(false);
  });
});

describe('backlog admission', () => {
  const body = () => ({
    outletId: OUT,
    slotId,
    items: [{ menuItemId: 'm1', qty: 1 }],
    paymentMethod: 'PAY_AT_COUNTER',
  });

  it('returns 503 for new checkouts while commands pile up, but keeps answering retries', async () => {
    const base = await pendingCount(outbox());
    const limited = await makeOrderHarness({ overrides: { outboxMaxPending: base + 2 } });
    limited.slots.set(slotId, fakeSlot(slotId, OUT));
    const auth = await limited.bearer('student', userId('bl'));
    const post = (key: string) =>
      request(limited.app)
        .post('/api/v1/orders')
        .set('Authorization', auth)
        .set('Idempotency-Key', key)
        .send(body());

    const firstKey = randomUUID();
    const first = await post(firstKey);
    expect(first.status).toBe(202);
    expect((await post(randomUUID())).status).toBe(202);
    expect((await post(randomUUID())).status).toBe(202); // exactly at the limit
    const before = metrics.counter('checkout_rejected_total', { reason: 'backlog' });
    const refused = await post(randomUUID());
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('UNAVAILABLE');
    expect(metrics.counter('checkout_rejected_total', { reason: 'backlog' })).toBe(before + 1);

    // An order that was already accepted is still answered.
    const retry = await post(firstKey);
    expect(retry.status).toBe(202);
    expect(retry.body.data.orderId).toBe(first.body.data.orderId);

    // The relay catches up: the backlog drains and new checkouts are accepted again.
    await relayAt(new Date()).tick();
    await sleep(200);
    expect((await post(randomUUID())).status).toBe(202);
  });

  it('refuses new checkouts when the oldest unsent command is too old', async () => {
    const limited = await makeOrderHarness({ overrides: { outboxMaxAgeMs: 5_000 } });
    limited.slots.set(slotId, fakeSlot(slotId, OUT));
    const auth = await limited.bearer('student', userId('age'));
    const stuck = command(`fault.age.${run}`);
    await enqueueOutbox(outbox(), stuck, { exchange: EXCHANGES.commands, routingKey: SPY_KEY });
    await outbox().updateOne(
      { eventId: stuck.messageId },
      { $set: { createdAt: new Date(Date.now() - 60_000) } },
    );
    const res = await request(limited.app)
      .post('/api/v1/orders')
      .set('Authorization', auth)
      .set('Idempotency-Key', randomUUID())
      .send(body());
    expect(res.status).toBe(503);
    await outbox().deleteOne({ eventId: stuck.messageId });
  });
});
