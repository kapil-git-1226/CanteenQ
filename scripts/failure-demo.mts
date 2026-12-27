import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { MongoClient } from 'mongodb';

const project = 'canteenq-failure-demo';
const gatewayPort = 14000;
const mongoPort = 37017;
const compose = (...args: string[]) =>
  execFileSync(
    'docker',
    [
      'compose',
      '-p',
      project,
      '-f',
      'compose.yaml',
      '-f',
      'infrastructure/testing/compose.failure-demo.yaml',
      ...args,
    ],
    { encoding: 'utf8', timeout: 120_000 },
  );

// Verify the read and fault targets are the same isolated Compose project.
assert.equal(compose('port', 'api-gateway', '4000').trim(), `127.0.0.1:${gatewayPort}`);
assert.equal(compose('port', 'mongodb', '27017').trim(), `127.0.0.1:${mongoPort}`);
assert.equal(
  compose('ps', '--status', 'running', '-q', 'catalog-service')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean).length,
  1,
);
process.env['E2E_GATEWAY_URL'] = `http://127.0.0.1:${gatewayPort}`;
const { call, checkout, createFixture, login, settle, sleep } =
  await import('../tests/e2e/helpers.js');

const username = process.env['MONGO_CATALOG_USER'];
const password = process.env['MONGO_CATALOG_PASSWORD'];
assert(username && password, 'Catalog database credentials are required');
const dbName = 'canteenq_catalog';
const client = new MongoClient(
  `mongodb://${encodeURIComponent(username)}:${encodeURIComponent(password)}@127.0.0.1:${mongoPort}/${dbName}?authSource=${dbName}&directConnection=true`,
  { serverSelectionTimeoutMS: 5_000 },
);

async function waitFor<T>(read: () => Promise<T>, matches: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000;
  do {
    const value = await read();
    if (matches(value)) return value;
    await sleep(250);
  } while (Date.now() < deadline);
  throw new Error('Reservation counters did not reach the expected state');
}

try {
  const admin = await login('admin@canteenq.local');
  const students = await Promise.all([
    login('student1@canteenq.local'),
    login('student2@canteenq.local'),
  ]);
  const fixture = await createFixture(admin, 'failure-demo');
  const { outletId, serviceDate, limitedItemId } = fixture;
  const raceSlot = fixture.slotIds[0]!;
  const restartSlot = fixture.slotIds[1]!;
  const stockUpdate = await call('PATCH', `/menu/${limitedItemId}/stock`, admin, {
    serviceDate,
    newLimit: 1,
  });
  assert.equal(stockUpdate.status, 200);

  const inventory = client
    .db(dbName)
    .collection<{ available: number; held: number; allocated: number; limit: number }>('inventory');
  async function readStock() {
    const row = await inventory.findOne({ outletId, menuItemId: limitedItemId, serviceDate });
    assert(row, 'Expected a finite inventory row');
    const { available, held, allocated, limit } = row;
    assert(available >= 0 && held >= 0 && allocated >= 0);
    assert.equal(available + held + allocated, limit);
    return { available, held, allocated };
  }

  async function readSlot(slotId: string) {
    const reply = await call('GET', `/outlets/${outletId}/slots?date=${serviceDate}`, students[0]!);
    assert.equal(reply.status, 200);
    const slot = (
      reply.body.data as {
        id: string;
        held: number;
        booked: number;
        capacity: number;
        remaining: number;
      }[]
    ).find((entry) => entry.id === slotId);
    assert(slot, 'Expected a pickup window');
    const { held, booked, remaining, capacity } = slot;
    assert(held >= 0 && booked >= 0 && remaining >= 0);
    assert.equal(held + booked + remaining, capacity);
    return { held, booked, remaining };
  }

  const body = (slotId: string) => ({
    outletId,
    slotId,
    items: [{ menuItemId: limitedItemId, qty: 1 }],
  });
  const available = { available: 1, held: 0, allocated: 0 };
  const allocated = { available: 0, held: 0, allocated: 1 };
  const initialStock = await readStock();
  assert.deepEqual(initialStock, available);

  async function cancel(token: string, orderId: string, slotId: string, originalRemaining: number) {
    const response = await call('POST', `/orders/${orderId}/cancel`, token);
    assert.equal(response.status, 202);
    assert.equal((await settle(token, orderId)).status, 'CANCELLED');
    const stock = await readStock();
    const pickup = await readSlot(slotId);
    assert.deepEqual(stock, available);
    assert.deepEqual(pickup, { held: 0, booked: 0, remaining: originalRemaining });
    return { stock, pickup };
  }

  const raceBefore = await readSlot(raceSlot);
  assert.equal(raceBefore.held + raceBefore.booked, 0);
  const submitted = await Promise.all(students.map((token) => checkout(token, body(raceSlot))));
  assert(submitted.every((response) => response.status === 202));
  const orders = await Promise.all(
    submitted.map((response, index) => settle(students[index]!, response.body.data.orderId)),
  );
  const winner = orders.findIndex((order) => order.status === 'PLACED');
  const loser = orders.findIndex((order) => order.status === 'FAILED');
  assert(winner >= 0 && loser >= 0);
  assert.equal(orders[loser].failureReason, 'INSUFFICIENT_STOCK');
  assert.equal(orders[loser].tokenNumber, null);
  const raceStock = await readStock();
  const racePickup = await readSlot(raceSlot);
  assert.deepEqual(raceStock, allocated);
  assert.deepEqual(racePickup, { held: 0, booked: 1, remaining: raceBefore.remaining - 1 });
  const raceReleased = await cancel(
    students[winner]!,
    orders[winner].id,
    raceSlot,
    raceBefore.remaining,
  );

  const restartBefore = await readSlot(restartSlot);
  assert.equal(restartBefore.held + restartBefore.booked, 0);
  let interrupted;
  try {
    // Stop the catalog consumer before submission to make the interruption deterministic.
    // Restart it with a checkout still pending and a confirmed observation of the pickup hold.
    compose('stop', 'catalog-service');
    const response = await checkout(students[0]!, body(restartSlot));
    assert.equal(response.status, 202);
    const orderId = response.body.data.orderId as string;
    const pickup = await waitFor(
      () => readSlot(restartSlot),
      (slot) => slot.held === 1 && slot.booked === 0,
    );
    const pending = await call('GET', `/orders/${orderId}`, students[0]!);
    assert.equal(pending.body.data.order.status, 'PENDING_CHECKOUT');
    const stock = await readStock();
    assert.deepEqual(stock, available);
    assert.deepEqual(pickup, { held: 1, booked: 0, remaining: restartBefore.remaining - 1 });
    interrupted = { orderId, stock, pickup };
  } finally {
    compose('start', 'catalog-service');
  }

  assert(interrupted);
  const recovered = await settle(students[0]!, interrupted.orderId, 120_000);
  assert.equal(recovered.status, 'PLACED');
  assert(recovered.tokenNumber > 0);
  const restartedStock = await readStock();
  const restartedPickup = await readSlot(restartSlot);
  assert.deepEqual(restartedStock, allocated);
  assert.deepEqual(restartedPickup, { held: 0, booked: 1, remaining: restartBefore.remaining - 1 });
  const restartReleased = await cancel(
    students[0]!,
    recovered.id,
    restartSlot,
    restartBefore.remaining,
  );

  console.log(
    JSON.stringify(
      {
        evidence: 'live-disposable-compose',
        lastPortion: {
          concurrentStudents: students.length,
          before: { stock: initialStock, pickup: raceBefore },
          placed: 1,
          failed: { count: 1, reason: 'INSUFFICIENT_STOCK' },
          settled: { stock: raceStock, pickup: racePickup },
          afterCancellation: raceReleased,
        },
        restart: {
          service: 'catalog-service',
          duringInterruption: {
            orderStatus: 'PENDING_CHECKOUT',
            stock: interrupted.stock,
            pickup: interrupted.pickup,
          },
          afterRestart: {
            orderStatus: recovered.status,
            stock: restartedStock,
            pickup: restartedPickup,
          },
          afterCancellation: restartReleased,
        },
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
}
