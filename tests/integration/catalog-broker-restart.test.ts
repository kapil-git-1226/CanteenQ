import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { outboxCollection } from '../../services/catalog-service/src/db/collections.js';
import { InventoryModel } from '../../services/catalog-service/src/models/inventory.model.js';
import { MenuItemModel } from '../../services/catalog-service/src/models/menu-item.model.js';
import { OutletModel } from '../../services/catalog-service/src/models/outlet.model.js';
import {
  cleanupCatalogDb,
  connectCatalogDb,
  makeMessagingHarness,
  outletId,
  run,
  sleep,
  waitFor,
  type MessagingHarness,
} from './helpers/catalog.js';

/**
 * Restarts the real RabbitMQ container (`docker compose`, run from the repository root, the same
 * way CI starts it) to prove the outbox replays after a broker outage and that consumers
 * re-attach. Needs the Compose `rabbitmq` service; the broker is always started again afterwards.
 */
const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, '..', '..');
const compose = (...args: string[]) =>
  execFileAsync('docker', ['compose', ...args], { cwd: repoRoot, timeout: 90_000 });

const O = outletId('rst');
const orderId = (label: string) => `it${run}-${label}`;

/** `waitFor` only polls while the callback returns undefined, so map false to undefined. */
const until = (cond: () => boolean, timeoutMs = 90_000) =>
  waitFor(() => (cond() ? true : undefined), timeoutMs);

async function pollAsync<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 15_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition');
    await sleep(100);
  }
}

const repliesFor = (h: MessagingHarness, order: string, type: string) =>
  h.replies.filter((r) => (r.payload as { orderId?: string }).orderId === order && r.type === type);

describe('broker restart: outbox replay and consumer recovery', () => {
  let h: MessagingHarness;
  let itemId: string;

  beforeAll(async () => {
    await connectCatalogDb();
    await OutletModel.create({
      _id: O,
      name: 'Restart Test Outlet',
      location: 'Block R',
      timezone: 'Asia/Kolkata',
      openTime: '08:00',
      closeTime: '20:00',
      active: true,
      configVersion: 1,
    });
    const item = await MenuItemModel.create({
      outletId: O,
      name: `restart-${run}`,
      description: '',
      category: 'Snacks',
      imageUrl: null,
      pricePaise: 5000,
      isVeg: true,
      isAvailable: true,
      isDeleted: false,
      dailyStockLimit: 10,
      prepTimeMins: 5,
      version: 1,
    });
    itemId = item._id.toString();
    // Relay stays off so the reply is observable as PENDING before and during the outage.
    h = await makeMessagingHarness({ autoStartRelay: false });
  });

  afterAll(async () => {
    // Never leave the shared broker stopped, whatever happened in the test.
    await compose('start', 'rabbitmq').catch(() => undefined);
    await h.stop();
    await cleanupCatalogDb();
  });

  it('delivers a reply committed before the outage exactly once after the restart, and commands flow again', async () => {
    const order = orderId('restart1');
    await h.publishReserve(
      order,
      O,
      '2026-09-01',
      [{ menuItemId: itemId, qty: 2 }],
      new Date(Date.now() + 10 * 60_000),
    );

    // The consumer commits the stock hold and the PENDING outbox row. Nothing is published yet.
    const pending = await pollAsync(() =>
      outboxCollection().findOne({ type: 'inventory.reserved', 'payload.payload.orderId': order }),
    );
    expect(pending.state).toBe('PENDING');
    expect(
      await InventoryModel.findOne({
        outletId: O,
        menuItemId: itemId,
        serviceDate: '2026-09-01',
      }).lean(),
    ).toMatchObject({ held: 2, available: 8 });

    // Outage. The relay must refuse to publish and must not lose or alter the record.
    await compose('stop', 'rabbitmq');
    await until(() => !h.conn.isConnected, 30_000);
    expect(await h.relayTick()).toBe(0);
    const duringOutage = await outboxCollection().findOne({ eventId: pending.eventId });
    expect(duringOutage?.state).toBe('PENDING');

    // Recovery: the connection returns on its own and the hooks re-declare topology and consumers.
    await compose('start', 'rabbitmq');
    await until(() => h.conn.isConnected);
    await sleep(1_500); // let the ready hooks finish re-attaching consumers

    // Replay: the same event is published and marked only after the broker confirms.
    h.relay.start();
    await until(() => repliesFor(h, order, 'inventory.reserved').length > 0, 30_000);
    const published = await pollAsync(async () => {
      const row = await outboxCollection().findOne({ eventId: pending.eventId });
      return row?.state === 'PUBLISHED' ? row : null;
    });
    expect(published.eventId).toBe(pending.eventId);

    // Exactly once: no duplicate delivery from the replay.
    await sleep(800);
    expect(repliesFor(h, order, 'inventory.reserved')).toHaveLength(1);

    // The command consumer re-attached after the restart: a new command is processed end to end.
    await h.publishConfirm(order);
    await until(() => repliesFor(h, order, 'inventory.confirmed').length > 0, 30_000);
    expect(
      await InventoryModel.findOne({
        outletId: O,
        menuItemId: itemId,
        serviceDate: '2026-09-01',
      }).lean(),
    ).toMatchObject({ held: 0, allocated: 2, available: 8 });
  }, 180_000);
});
