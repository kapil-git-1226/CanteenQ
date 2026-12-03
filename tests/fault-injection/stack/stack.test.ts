import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  checkout,
  createFixture,
  login,
  settle,
  sleep,
  type Fixture,
} from '../../e2e/helpers.js';

/**
 * Real faults against the running Compose stack: processes are killed and stopped while orders are
 * in flight. Run only in a disposable environment (planning.md Phase 5): it stops RabbitMQ and
 * services. Every test starts what it stopped, even when it fails.
 */
const root = join(import.meta.dirname, '..', '..', '..');
const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', ...args], { cwd: root, stdio: 'pipe', timeout: 120_000 });

let student: string;
let fx: Fixture;
let slotCursor = 0;
const nextSlot = () => fx.slotIds[slotCursor++ % fx.slotIds.length]!;
const body = () => ({
  outletId: fx.outletId,
  slotId: nextSlot(),
  items: [{ menuItemId: fx.itemId, qty: 1 }],
});

beforeAll(async () => {
  const admin = await login('admin@canteenq.local');
  student = await login('student1@canteenq.local');
  fx = await createFixture(admin, 'faults');
});

afterAll(() => {
  // Leave the stack as it was found, whatever happened above.
  compose('start', 'rabbitmq', 'catalog-service', 'slot-service', 'order-service');
});

async function waitForGateway(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const r = await fetch('http://localhost:4000/api/v1/health').catch(() => null);
    if (r?.ok) return;
    await sleep(1_000);
  }
  throw new Error('gateway did not become healthy');
}

describe('faults during checkout', () => {
  it('order service killed right after it accepted the order: the order still completes', async () => {
    const res = await checkout(student, body());
    expect(res.status).toBe(202);
    compose('kill', 'order-service');
    await sleep(3_000);
    compose('start', 'order-service');
    const order = await settle(student, res.body.data.orderId, 120_000);
    expect(order.status).toBe('PLACED');
    expect(order.tokenNumber).toBeGreaterThan(0);
  });

  it('catalog service down while the saga is waiting for stock: it completes after the restart', async () => {
    compose('stop', 'catalog-service');
    const res = await checkout(student, body());
    expect(res.status).toBe(202); // accepted: the order only needs its own database to start
    await sleep(8_000); // the slot is reserved, the stock command waits in the durable queue
    const mid = await call('GET', `/orders/${res.body.data.orderId}`, student);
    expect(mid.body.data.order.status).toBe('PENDING_CHECKOUT'); // not placed, not failed
    compose('start', 'catalog-service');
    const order = await settle(student, res.body.data.orderId, 120_000);
    expect(order.status).toBe('PLACED');
  });

  it('slot service down: new checkouts are refused, nothing is created, and it works again afterwards', async () => {
    compose('stop', 'slot-service');
    const refused = await checkout(student, body());
    expect(refused.status).toBe(503);
    const before = await call('GET', '/orders/mine?limit=100', student);
    compose('start', 'slot-service');
    await sleep(8_000);
    const after = await checkout(student, body());
    expect(after.status).toBe(202);
    expect((await settle(student, after.body.data.orderId, 120_000)).status).toBe('PLACED');
    // The refused attempt left no order behind.
    expect(before.body.data.some((o: { status: string }) => o.status === 'PENDING_CHECKOUT')).toBe(
      false,
    );
  });

  it('broker stopped: checkouts are accepted as pending, and everything completes when it returns', async () => {
    compose('stop', 'rabbitmq');
    await sleep(3_000);
    const res = await checkout(student, body());
    expect(res.status).toBe(202);
    await sleep(5_000);
    const mid = await call('GET', `/orders/${res.body.data.orderId}`, student);
    expect(mid.body.data.order.status).toBe('PENDING_CHECKOUT');
    compose('start', 'rabbitmq');
    await waitForGateway();
    const order = await settle(student, res.body.data.orderId, 180_000);
    expect(order.status).toBe('PLACED');
  });
});
