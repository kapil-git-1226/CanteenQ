import { DATABASE_OWNERS, EXCHANGES, SERVICES } from '@canteenq/contracts';
import {
  enqueueOutbox,
  ensureInboxIndexes,
  ensureOutboxIndexes,
  inboxCollection,
  leaseDue,
  markPublished,
  outboxCollection,
  processOnce,
} from '@canteenq/messaging';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbNameOf, mongoAnonymousUri, mongoUri, runId, smokeMessage } from './helpers/env.js';

const run = runId();
const clients: MongoClient[] = [];
const open = async (uri: string) => {
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
  await c.connect();
  clients.push(c);
  return c;
};

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
});

describe('replica set and transactions', () => {
  let catalog: MongoClient;
  beforeAll(async () => {
    catalog = await open(mongoUri('catalog'));
  });
  afterAll(async () => {
    const db = catalog.db(dbNameOf('catalog'));
    for (const n of [`txn_${run}`])
      await db
        .collection(n)
        .drop()
        .catch(() => undefined);
  });

  it('is a single-node replica set rs0 with a writable primary', async () => {
    const hello = await catalog.db('admin').command({ hello: 1 });
    expect(hello['setName']).toBe('rs0');
    expect(hello['isWritablePrimary']).toBe(true);
  });

  it('commits a multi-document transaction', async () => {
    const col = catalog.db(dbNameOf('catalog')).collection(`txn_${run}`);
    const session = catalog.startSession();
    try {
      await session.withTransaction(async () => {
        await col.insertOne({ k: 'a' }, { session });
        await col.insertOne({ k: 'b' }, { session });
      });
    } finally {
      await session.endSession();
    }
    expect(await col.countDocuments({ k: { $in: ['a', 'b'] } })).toBe(2);
  });

  it('aborts a transaction atomically: no partial writes remain', async () => {
    const col = catalog.db(dbNameOf('catalog')).collection(`txn_${run}`);
    const before = await col.countDocuments();
    const session = catalog.startSession();
    try {
      await expect(
        session.withTransaction(async () => {
          await col.insertOne({ k: 'c' }, { session });
          await col.insertOne({ k: 'd' }, { session });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
    } finally {
      await session.endSession();
    }
    expect(await col.countDocuments()).toBe(before);
    expect(await col.countDocuments({ k: { $in: ['c', 'd'] } })).toBe(0);
  });
});

describe('per-service database isolation', () => {
  it('each service user can write its own database', async () => {
    for (const key of DATABASE_OWNERS) {
      const c = await open(mongoUri(key));
      const col = c.db(dbNameOf(key)).collection(`iso_${run}`);
      await col.insertOne({ ok: true });
      expect(await col.countDocuments()).toBe(1);
      await col.drop();
    }
  });

  it('the auth user cannot read or write the catalog database (Unauthorized)', async () => {
    const auth = await open(mongoUri('auth'));
    const foreign = auth.db(dbNameOf('catalog')).collection(`iso_${run}`);
    await expect(foreign.findOne({})).rejects.toMatchObject({ code: 13 });
    await expect(foreign.insertOne({ x: 1 })).rejects.toMatchObject({ code: 13 });
  });

  it('no service user can reach any other service database', async () => {
    for (const a of DATABASE_OWNERS) {
      const c = await open(mongoUri(a));
      for (const b of DATABASE_OWNERS) {
        if (a === b) continue;
        await expect(
          c.db(dbNameOf(b)).collection('probe').findOne({}),
          `${a} -> ${b}`,
        ).rejects.toMatchObject({ code: 13 });
      }
    }
  });

  it('service users cannot administer the cluster or see other databases', async () => {
    const c = await open(mongoUri('order'));
    // listDatabases is filtered to databases the user may access: foreign databases never appear.
    const listed = await c.db('admin').command({ listDatabases: 1 });
    const names = (listed['databases'] as { name: string }[]).map((d) => d.name);
    for (const other of DATABASE_OWNERS.filter((k) => k !== 'order')) {
      expect(names).not.toContain(dbNameOf(other));
    }
    expect(names).not.toContain('admin');
    await expect(c.db('admin').collection('system.users').findOne({})).rejects.toMatchObject({
      code: 13,
    });
    await expect(c.db('admin').command({ replSetGetStatus: 1 })).rejects.toMatchObject({
      code: 13,
    });
    await expect(
      c.db(dbNameOf('order')).command({ createUser: 'rogue', pwd: 'x', roles: [] }),
    ).rejects.toMatchObject({ code: 13 });
  });

  it('anonymous connections cannot read data', async () => {
    const anon = await open(mongoAnonymousUri());
    await expect(
      anon.db(dbNameOf('catalog')).collection('probe').findOne({}),
    ).rejects.toMatchObject({
      code: 13,
    });
  });

  it('each owner has a distinct database name', () => {
    const names = DATABASE_OWNERS.map((k) => SERVICES[k].database);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('outbox and inbox utilities (real MongoDB)', () => {
  let client: MongoClient;
  beforeAll(async () => {
    client = await open(mongoUri('order'));
  });
  afterAll(async () => {
    const db = client.db(dbNameOf('order'));
    for (const n of [
      `domain_${run}`,
      `outbox_${run}`,
      `inbox_${run}`,
      `outbox2_${run}`,
      `outbox3_${run}`,
    ]) {
      await db
        .collection(n)
        .drop()
        .catch(() => undefined);
    }
  });
  const route = { exchange: EXCHANGES.events, routingKey: 'system.smoke' };

  it('outbox record and domain write commit together', async () => {
    const db = client.db(dbNameOf('order'));
    const domain = db.collection(`domain_${run}`);
    const outbox = outboxCollection(db, `outbox_${run}`);
    await ensureOutboxIndexes(outbox);
    const msg = smokeMessage('commit');
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await domain.insertOne({ id: msg.messageId }, { session });
        await enqueueOutbox(outbox, msg, route, session);
      });
    } finally {
      await session.endSession();
    }
    expect(await domain.countDocuments({ id: msg.messageId })).toBe(1);
    expect((await outbox.findOne({ eventId: msg.messageId }))?.state).toBe('PENDING');
  });

  it('outbox record and domain write abort together', async () => {
    const db = client.db(dbNameOf('order'));
    const domain = db.collection(`domain_${run}`);
    const outbox = outboxCollection(db, `outbox_${run}`);
    const msg = smokeMessage('abort');
    const session = client.startSession();
    try {
      await expect(
        session.withTransaction(async () => {
          await domain.insertOne({ id: msg.messageId }, { session });
          await enqueueOutbox(outbox, msg, route, session);
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
    } finally {
      await session.endSession();
    }
    expect(await domain.countDocuments({ id: msg.messageId })).toBe(0);
    expect(await outbox.countDocuments({ eventId: msg.messageId })).toBe(0);
  });

  it('rejects a duplicate eventId (unique index)', async () => {
    const outbox = outboxCollection(client.db(dbNameOf('order')), `outbox_${run}`);
    const msg = smokeMessage('dup');
    await enqueueOutbox(outbox, msg, route);
    await expect(enqueueOutbox(outbox, msg, route)).rejects.toMatchObject({ code: 11000 });
  });

  it('leases are fenced: a stale lease holder cannot mark a record published', async () => {
    const outbox = outboxCollection(client.db(dbNameOf('order')), `outbox2_${run}`);
    await ensureOutboxIndexes(outbox);
    const t0 = new Date();
    await enqueueOutbox(outbox, smokeMessage('fence'), route, undefined, t0);

    const [a] = await leaseDue(outbox, t0, 5, 1_000);
    expect(a?.leaseVersion).toBe(1);
    expect(await leaseDue(outbox, t0, 5, 1_000)).toHaveLength(0); // still leased

    const later = new Date(t0.getTime() + 2_000); // lease expired, second worker takes over
    const [b] = await leaseDue(outbox, later, 5, 1_000);
    expect(b?.leaseVersion).toBe(2);

    expect(await markPublished(outbox, a!, later)).toBe(false); // fenced out
    expect(await markPublished(outbox, b!, later)).toBe(true);
    expect(await markPublished(outbox, b!, later)).toBe(false); // already published
  });

  it('concurrent lessees never receive the same record', async () => {
    const outbox = outboxCollection(client.db(dbNameOf('order')), `outbox3_${run}`);
    await ensureOutboxIndexes(outbox);
    const now = new Date();
    for (let i = 0; i < 12; i++)
      await enqueueOutbox(outbox, smokeMessage(`c${i}`), route, undefined, now);
    const batches = await Promise.all(
      Array.from({ length: 5 }, () => leaseDue(outbox, now, 12, 30_000)),
    );
    const ids = batches.flat().map((r) => r.eventId);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
  });

  it('inbox runs the work exactly once for concurrent duplicate deliveries', async () => {
    const db = client.db(dbNameOf('order'));
    const inbox = inboxCollection(db, `inbox_${run}`);
    await ensureInboxIndexes(inbox);
    const domain = db.collection(`domain_${run}`);
    const messageId = smokeMessage().messageId;

    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        processOnce(client, inbox, 'test-consumer', messageId, async (session) => {
          await domain.insertOne({ inboxFor: messageId }, { session });
          return 'done';
        }),
      ),
    );
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(results.filter((r) => r.duplicate)).toHaveLength(5);
    expect(await domain.countDocuments({ inboxFor: messageId })).toBe(1);
  });

  it('inbox does not record a message whose work failed (redelivery can retry)', async () => {
    const db = client.db(dbNameOf('order'));
    const inbox = inboxCollection(db, `inbox_${run}`);
    const messageId = smokeMessage().messageId;
    await expect(
      processOnce(client, inbox, 'test-consumer', messageId, async () => {
        throw new Error('handler failed');
      }),
    ).rejects.toThrow('handler failed');
    expect(await inbox.countDocuments({ messageId })).toBe(0);

    const retry = await processOnce(client, inbox, 'test-consumer', messageId, async () => 'ok');
    expect(retry).toEqual({ duplicate: false, value: 'ok' });
    const again = await processOnce(client, inbox, 'test-consumer', messageId, async () => 'ok');
    expect(again).toEqual({ duplicate: true });
  });
});
