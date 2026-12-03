import { randomUUID } from 'node:crypto';
import { createLogger } from '@canteenq/logger';
import type { Message } from '@canteenq/contracts';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  inboxCollection,
  noShowLogCollection,
} from '../../services/auth-service/src/db/collections.js';
import { ensureIndexes } from '../../services/auth-service/src/db/indexes.js';
import { handleOrderEvent } from '../../services/auth-service/src/events/consumers/order-events.consumer.js';
import { UserModel } from '../../services/auth-service/src/models/user.model.js';
import { mongoUri, runId } from './helpers/env.js';

const run = runId();
const logger = createLogger({ service: 'auth-test', level: 'silent' });
const orderIds: string[] = [];
const messageIds: string[] = [];
let userId: string;

const noShow = (orderId: string, uid: string, messageId = randomUUID()): Message => {
  orderIds.push(orderId);
  messageIds.push(messageId);
  return {
    messageId,
    kind: 'event',
    type: 'order.no_show',
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'order-service',
    correlationId: orderId,
    aggregateId: orderId,
    aggregateVersion: 1,
    payload: {
      orderId,
      userId: uid,
      outletId: 'o1',
      slotId: 'a'.repeat(24),
      serviceDate: '2030-06-10',
      status: 'NO_SHOW',
      tokenNumber: 4,
      totalPaise: 5000,
      items: [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 2500, qty: 2 }],
      version: 7,
    },
  } as Message;
};
const count = async () => (await UserModel.findById(userId).lean())!.noShowCount;

beforeAll(async () => {
  await mongoose.connect(mongoUri('auth'), { serverSelectionTimeoutMS: 5_000, autoIndex: false });
  await ensureIndexes();
  const u = await UserModel.create({
    name: 'No Show',
    email: `noshow-${run}@example.test`,
    passwordHash: 'x',
    role: 'student',
  });
  userId = u._id.toString();
});

afterAll(async () => {
  await UserModel.deleteOne({ _id: userId });
  await noShowLogCollection().deleteMany({ orderId: { $in: orderIds } });
  await inboxCollection().deleteMany({ messageId: { $in: messageIds } });
  await mongoose.disconnect();
});

describe('no-show warnings', () => {
  it('counts one warning for a no-show event', async () => {
    expect(await count()).toBe(0);
    expect(await handleOrderEvent(noShow(`ord-${run}-1`, userId), { logger })).toBe('counted');
    expect(await count()).toBe(1);
  });

  it('counts a redelivered message once', async () => {
    const m = noShow(`ord-${run}-2`, userId);
    await handleOrderEvent(m, { logger });
    expect(await handleOrderEvent(m, { logger })).toBe('duplicate');
    expect(await count()).toBe(2);
  });

  it('counts the same order once even under a different message id', async () => {
    await handleOrderEvent(noShow(`ord-${run}-3`, userId), { logger });
    expect(await handleOrderEvent(noShow(`ord-${run}-3`, userId), { logger })).toBe('duplicate');
    expect(await count()).toBe(3);
  });

  it('counts 20 parallel deliveries of one event once', async () => {
    const m = noShow(`ord-${run}-4`, userId);
    await Promise.all(Array.from({ length: 20 }, () => handleOrderEvent(m, { logger })));
    expect(await count()).toBe(4);
  });

  it('ignores other events and ids that are not accounts, and never blocks the user', async () => {
    const other = { ...noShow(`ord-${run}-5`, userId), type: 'order.ready' } as unknown as Message;
    expect(await handleOrderEvent(other, { logger })).toBe('ignored');
    expect(await handleOrderEvent(noShow(`ord-${run}-6`, 'not-an-account'), { logger })).toBe(
      'ignored',
    );
    expect(await count()).toBe(4);
    expect((await UserModel.findById(userId).lean())!.isBlocked).toBe(false);
  });
});
