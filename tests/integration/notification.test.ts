import { generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EXCHANGES, QUEUES, type Message } from '@canteenq/contracts';
import { importPrivateKey, importPublicKey, signAccessToken } from '@canteenq/http-common';
import { createLogger } from '@canteenq/logger';
import {
  BrokerConnection,
  declareTopology,
  publishConfirmed,
  type RunningConsumer,
} from '@canteenq/messaging';
import { io as connectClient, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NOTIFICATION_EVENT_KEYS,
  toEmissions,
} from '../../services/notification-service/src/domain/emissions.js';
import { rooms, type OrderAccess } from '../../services/notification-service/src/domain/rooms.js';
import { startNotificationConsumer } from '../../services/notification-service/src/events/consumer.js';
import {
  createRealtime,
  type Realtime,
} from '../../services/notification-service/src/sockets/realtime.js';
import { rabbitAdminUrl, runId } from './helpers/env.js';

const run = runId();
const logger = createLogger({ service: 'notification-test', level: 'silent' });
const pem = (k: KeyObject, t: 'pkcs8' | 'spki') => k.export({ type: t, format: 'pem' }).toString();
const OUT = `o${run}`;
const ORDER_ID = 'a'.repeat(24);
const orders = new Map<string, OrderAccess>();
let lookupFails = false;

let http: Server;
let realtime: Realtime;
let url: string;
let sign: (
  claims: { sub: string; role: 'student' | 'staff' | 'admin'; outletId?: string },
  ttl?: number,
  now?: Date,
) => Promise<string>;
const open: Socket[] = [];

beforeAll(async () => {
  const access = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const priv = await importPrivateKey(pem(access.privateKey, 'pkcs8'));
  sign = async (claims, ttl = 900, now = new Date()) =>
    (await signAccessToken({ privateKey: priv, ttlSeconds: ttl }, { ...claims, tv: 0 }, now)).token;
  orders.set(ORDER_ID, { orderId: ORDER_ID, userId: 'alice', outletId: OUT });
  http = createServer();
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  realtime = createRealtime({
    http,
    logger,
    clientOrigin: 'http://localhost:5173',
    accessPublicKey: await importPublicKey(pem(access.publicKey, 'spki')),
    issuer: 'canteenq-auth',
    audience: 'canteenq-api',
    orders: {
      get: async (id) => {
        if (lookupFails) throw new Error('order service down');
        return orders.get(id) ?? null;
      },
    },
  });
});

afterAll(async () => {
  for (const s of open) s.close();
  await realtime.close();
  http.close();
});

async function connect(token: string | undefined): Promise<Socket> {
  const socket = connectClient(url, {
    transports: ['websocket'],
    auth: token === undefined ? {} : { token },
    reconnection: false,
  });
  open.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.on('connect', () => resolve());
    socket.on('connect_error', (e) => reject(e));
  });
  return socket;
}
const refused = async (token: string | undefined) =>
  connect(token).then(
    () => 'connected',
    (e: Error) => e.message,
  );
const join = (s: Socket, event: string, payload: unknown) =>
  new Promise<{ ok: boolean; error?: string }>((resolve) => s.emit(event, payload, resolve));
const listen = (s: Socket, event: string) => {
  const got: unknown[] = [];
  s.on(event, (p) => got.push(p));
  return got;
};
const settle = () => new Promise((r) => setTimeout(r, 150));

describe('handshake', () => {
  it('refuses a missing, malformed, wrongly signed or expired token', async () => {
    expect(await refused(undefined)).toBe('UNAUTHENTICATED');
    expect(await refused('not-a-token')).toBe('UNAUTHENTICATED');
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const forged = (
      await signAccessToken(
        { privateKey: await importPrivateKey(pem(other.privateKey, 'pkcs8')) },
        { sub: 'alice', role: 'student', tv: 0 },
      )
    ).token;
    expect(await refused(forged)).toBe('UNAUTHENTICATED');
    const expired = await sign(
      { sub: 'alice', role: 'student' },
      60,
      new Date(Date.now() - 3_600_000),
    );
    expect(await refused(expired)).toBe('UNAUTHENTICATED');
  });

  it('tells the client and disconnects it when its token expires', async () => {
    const s = await connect(await sign({ sub: 'shortlived', role: 'student' }, 1));
    const told = new Promise<boolean>((resolve) => s.on('auth:expired', () => resolve(true)));
    const closed = new Promise<string>((resolve) =>
      s.on('disconnect', (reason) => resolve(reason)),
    );
    expect(await told).toBe(true);
    expect(await closed).toBe('io server disconnect');
  }, 10_000);
});

describe('room isolation', () => {
  it('sends a user room emission only to that user', async () => {
    const alice = await connect(await sign({ sub: 'alice', role: 'student' }));
    const bob = await connect(await sign({ sub: 'bob', role: 'student' }));
    const a = listen(alice, 'order:status');
    const b = listen(bob, 'order:status');
    realtime.emit([
      { room: rooms.user('alice'), event: 'order:status', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(0);
  });

  it('lets only the owner, the outlet staff and admins into an order room, with one answer for everything else', async () => {
    const alice = await connect(await sign({ sub: 'alice', role: 'student' }));
    const bob = await connect(await sign({ sub: 'bob', role: 'student' }));
    const mine = await connect(await sign({ sub: 'st1', role: 'staff', outletId: OUT }));
    const elsewhere = await connect(await sign({ sub: 'st2', role: 'staff', outletId: 'zzz' }));
    const admin = await connect(await sign({ sub: 'adm', role: 'admin' }));
    expect(await join(alice, 'order:join', { orderId: ORDER_ID })).toEqual({ ok: true });
    expect(await join(mine, 'order:join', { orderId: ORDER_ID })).toEqual({ ok: true });
    expect(await join(admin, 'order:join', { orderId: ORDER_ID })).toEqual({ ok: true });
    const denied = { ok: false, error: 'NOT_FOUND' };
    expect(await join(bob, 'order:join', { orderId: ORDER_ID })).toEqual(denied);
    expect(await join(elsewhere, 'order:join', { orderId: ORDER_ID })).toEqual(denied);
    expect(await join(bob, 'order:join', { orderId: 'b'.repeat(24) })).toEqual(denied); // unknown
    expect(await join(bob, 'order:join', { orderId: 'nope' })).toEqual({
      ok: false,
      error: 'INVALID',
    });

    const got = {
      alice: listen(alice, 'order:status'),
      bob: listen(bob, 'order:status'),
      el: listen(elsewhere, 'order:status'),
    };
    realtime.emit([
      { room: rooms.order(ORDER_ID), event: 'order:status', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect(got.alice).toHaveLength(1);
    expect(got.bob).toHaveLength(0);
    expect(got.el).toHaveLength(0);
  });

  it('reports an unavailable order service instead of letting anyone in', async () => {
    const bob = await connect(await sign({ sub: 'bob', role: 'student' }));
    lookupFails = true;
    try {
      expect(await join(bob, 'order:join', { orderId: ORDER_ID })).toEqual({
        ok: false,
        error: 'UNAVAILABLE',
      });
    } finally {
      lookupFails = false;
    }
  });

  it('keeps kitchen rooms to the outlet staff and admins', async () => {
    const student = await connect(await sign({ sub: 'alice', role: 'student' }));
    const staff = await connect(await sign({ sub: 'st1', role: 'staff', outletId: OUT }));
    const other = await connect(await sign({ sub: 'st2', role: 'staff', outletId: 'zzz' }));
    const admin = await connect(await sign({ sub: 'adm', role: 'admin' }));
    expect(await join(student, 'outlet:join', { outletId: OUT })).toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
    expect(await join(other, 'outlet:join', { outletId: OUT })).toEqual({
      ok: false,
      error: 'FORBIDDEN',
    });
    expect(await join(staff, 'outlet:join', { outletId: OUT })).toEqual({ ok: true });
    expect(await join(admin, 'outlet:join', { outletId: OUT })).toEqual({ ok: true });
    const s = listen(staff, 'order:created');
    const st = listen(student, 'order:created');
    const o = listen(other, 'order:created');
    realtime.emit([
      { room: rooms.staff(OUT), event: 'order:created', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect([s.length, st.length, o.length]).toEqual([1, 0, 0]);
  });

  it('gives staff their own outlet room on connect, without asking', async () => {
    const staff = await connect(await sign({ sub: 'st1', role: 'staff', outletId: OUT }));
    const got = listen(staff, 'order:status');
    realtime.emit([
      { room: rooms.staff(OUT), event: 'order:status', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect(got).toHaveLength(1);
  });
});

describe('reconnect', () => {
  it('starts clean: rooms are not remembered, so the client must rejoin and refetch', async () => {
    const token = await sign({ sub: 'alice', role: 'student' });
    const first = await connect(token);
    await join(first, 'order:join', { orderId: ORDER_ID });
    first.close();
    const second = await connect(token);
    const got = listen(second, 'order:status');
    realtime.emit([
      { room: rooms.order(ORDER_ID), event: 'order:status', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect(got).toHaveLength(0); // not in the order room until it asks again
    expect(await join(second, 'order:join', { orderId: ORDER_ID })).toEqual({ ok: true });
    realtime.emit([
      { room: rooms.order(ORDER_ID), event: 'order:status', payload: { orderId: ORDER_ID } },
    ]);
    await settle();
    expect(got).toHaveLength(1);
  });
});

describe('from the broker to the socket', () => {
  it('turns a real order.ready event into an invalidation for the owner and the kitchen', async () => {
    const conn = new BrokerConnection({ url: rabbitAdminUrl(), logger });
    let consumer: RunningConsumer | undefined;
    conn.onReady(async (c) => {
      const ch = await c.createChannel();
      await declareTopology(ch, [
        {
          name: QUEUES.notificationEvents,
          bindings: NOTIFICATION_EVENT_KEYS.map((routingKey) => ({
            exchange: EXCHANGES.events,
            routingKey,
          })),
        },
      ]);
      await ch.purgeQueue(QUEUES.notificationEvents);
      await ch.close();
      consumer = await startNotificationConsumer(c, { logger, emit: realtime.emit });
    });
    await conn.start();
    try {
      const alice = await connect(await sign({ sub: 'alice', role: 'student' }));
      const staff = await connect(await sign({ sub: 'st1', role: 'staff', outletId: OUT }));
      const bob = await connect(await sign({ sub: 'bob', role: 'student' }));
      const a = listen(alice, 'order:status');
      const s = listen(staff, 'order:status');
      const b = listen(bob, 'order:status');
      const message = {
        messageId: randomUUID(),
        kind: 'event',
        type: 'order.ready',
        version: 1,
        occurredAt: new Date().toISOString(),
        producer: 'order-service',
        correlationId: ORDER_ID,
        aggregateId: ORDER_ID,
        aggregateVersion: 4,
        payload: {
          orderId: ORDER_ID,
          userId: 'alice',
          outletId: OUT,
          slotId: 'c'.repeat(24),
          serviceDate: '2030-06-10',
          status: 'READY',
          tokenNumber: 7,
          totalPaise: 5000,
          items: [{ menuItemId: 'm', name: 'Samosa', pricePaise: 2500, qty: 2 }],
          version: 4,
        },
      } as unknown as Message;
      expect(toEmissions(message).length).toBeGreaterThan(0);
      const started = Date.now();
      await publishConfirmed(conn, message, {
        exchange: EXCHANGES.events,
        routingKey: 'order.ready',
      });
      for (let i = 0; i < 100 && (a.length === 0 || s.length === 0); i++)
        await new Promise((r) => setTimeout(r, 20));
      const latency = Date.now() - started;
      expect(a).toEqual([{ orderId: ORDER_ID, status: 'READY', version: 4, outletId: OUT }]);
      expect(s).toHaveLength(1);
      expect(b).toHaveLength(0);
      expect(JSON.stringify(a)).not.toMatch(/Samosa|pricePaise|items/);
      // Measured, not promised: a local round trip from publish to socket is well under a second.
      expect(latency).toBeLessThan(1_000);
    } finally {
      await consumer?.stop();
      await conn.close();
    }
  });
});
