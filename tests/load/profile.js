/* global __ENV */
import http from 'k6/http';
import execution from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const fixture = JSON.parse(__ENV.CANTEENQ_LOAD_FIXTURE);
const unexpected = new Rate('unexpected_responses');
const conflicts = new Counter('checkout_capacity_conflicts');
const accepted = new Counter('checkout_accepted');
const browseLatency = new Trend('browse_http', true);
const checkoutLatency = new Trend('checkout_http', true);
const kitchenLatency = new Trend('kitchen_write_http', true);

export const options = {
  scenarios: {
    browse: {
      executor: 'shared-iterations',
      vus: 8,
      iterations: 120,
      exec: 'browse',
      maxDuration: '90s',
    },
    contention: {
      executor: 'per-vu-iterations',
      vus: 50,
      iterations: 1,
      exec: 'contend',
      maxDuration: '30s',
    },
    kitchen: {
      executor: 'shared-iterations',
      vus: 4,
      iterations: 12,
      exec: 'kitchen',
      maxDuration: '90s',
    },
  },
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)'],
  thresholds: {
    unexpected_responses: ['rate==0'],
    checks: ['rate==1'],
    'iterations{scenario:browse}': ['count==120'],
    'iterations{scenario:contention}': ['count==50'],
    'iterations{scenario:kitchen}': ['count==12'],
  },
};

function request(method, path, token, name, body, headers = {}) {
  return http.request(method, fixture.api + path, body ? JSON.stringify(body) : null, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
    tags: { name },
    responseCallback:
      name === 'checkout' ? http.expectedStatuses(202, 409) : http.expectedStatuses(200),
    timeout: '15s',
  });
}

function status(response, expected) {
  const ok = response.status === expected;
  unexpected.add(!ok);
  return check(response, { [`expected HTTP ${expected}`]: () => ok });
}

const slotPath = `/outlets/${fixture.outletId}/slots?date=${fixture.serviceDate}`;

export function browse() {
  const menu = request('GET', `/outlets/${fixture.outletId}/menu`, fixture.student, 'menu');
  const slots = request('GET', slotPath, fixture.student, 'slots');
  for (const response of [menu, slots]) {
    browseLatency.add(response.timings.duration);
    status(response, 200);
  }
  sleep(0.12);
}

export function contend() {
  const response = request(
    'POST',
    '/orders',
    fixture.student,
    'checkout',
    {
      outletId: fixture.outletId,
      slotId: fixture.slotId,
      paymentMethod: 'PAY_AT_COUNTER',
      items: [{ menuItemId: fixture.itemId, qty: 1 }],
    },
    {
      'Idempotency-Key': `${fixture.keyPrefix}${String(execution.vu.idInTest).padStart(12, '0')}`,
    },
  );
  checkoutLatency.add(response.timings.duration);
  const full = response.status === 409 && response.json('error.details.reason') === 'FULL';
  if (full) conflicts.add(1);
  if (response.status === 202) accepted.add(1);
  const ok = response.status === 202 || full;
  unexpected.add(!ok);
  check(response, { 'checkout accepted or window already full': () => ok });
}

export function kitchen() {
  const id = fixture.orderIds[execution.scenario.iterationInTest];
  const current = request('GET', `/orders/${id}`, fixture.student, 'order');
  if (!status(current, 200)) return;
  let version = current.json('data.order.version');
  for (const next of ['ACCEPTED', 'PREPARING', 'READY']) {
    const changed = request('PATCH', `/orders/${id}/status`, fixture.staff, 'kitchen transition', {
      status: next,
      expectedVersion: version,
    });
    kitchenLatency.add(changed.timings.duration);
    if (!status(changed, 200)) return;
    version = changed.json('data.order.version');
  }
}

export function teardown() {
  let orders = [];
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = request('GET', '/orders/mine?limit=100', fixture.student, 'settlement poll');
    if (!status(result, 200)) return;
    orders = result.json('data').filter((order) => order.slotId === fixture.slotId);
    if (
      orders.filter((order) => order.status === 'PLACED').length === 10 &&
      orders.every((order) => ['PLACED', 'FAILED'].includes(order.status))
    )
      break;
    sleep(1);
  }
  const placed = orders.filter((order) => order.status === 'PLACED');
  const slots = request('GET', slotPath, fixture.student, 'settled inventory');
  if (!status(slots, 200)) return;
  const slot = slots.json('data').find((item) => item.id === fixture.slotId);
  check(placed, {
    'ten orders placed': (value) => value.length === 10,
    'ten distinct positive tokens': (value) =>
      new Set(value.map((order) => order.tokenNumber)).size === 10 &&
      value.every((order) => order.tokenNumber > 0),
    'window counters settled': () => slot?.booked === 10 && slot.held === 0 && slot.remaining === 0,
    'remaining durable orders failed for capacity': () =>
      orders.every(
        (order) =>
          order.status === 'PLACED' ||
          (order.status === 'FAILED' && order.failureReason === 'SLOT_FULL'),
      ),
  });
}
