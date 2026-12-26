import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** End-to-end tests talk to the running Compose stack through the gateway, like a browser. */
export const GATEWAY = process.env['E2E_GATEWAY_URL'] ?? 'http://localhost:4000';

export function demoPassword(): string {
  if (process.env['DEMO_PASSWORD']) return process.env['DEMO_PASSWORD'];
  const env = readFileSync(join(process.cwd(), '.env'), 'utf8');
  const m = /^DEMO_PASSWORD=(.*)$/m.exec(env);
  if (!m?.[1])
    throw new Error('DEMO_PASSWORD missing: run `npm run env:init` and `npm run seed:demo`');
  return m[1].trim();
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Test helper: response bodies are inspected loosely by design.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Reply<T = any> {
  status: number;
  body: T;
}

/** One request; retries a few times on 429 so a busy minute does not fail unrelated tests. */
export async function call(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${GATEWAY}/api/v1${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.status === 429) {
      await sleep(2_000 * (attempt + 1));
      continue;
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  }
  throw new Error(`rate limited: ${method} ${path}`);
}

export async function login(email: string): Promise<string> {
  const r = await call('POST', '/auth/login', null, { email, password: demoPassword() });
  if (r.status !== 200) throw new Error(`login failed for ${email}: HTTP ${r.status}`);
  return r.body.data.accessToken as string;
}

export const IN_FLIGHT = new Set(['PENDING_CHECKOUT', 'COMPENSATING', 'CANCEL_PENDING']);

export function checkout(
  token: string,
  body: { outletId: string; slotId: string; items: { menuItemId: string; qty: number }[] },
  key: string = randomUUID(),
): Promise<Reply> {
  return call(
    'POST',
    '/orders',
    token,
    { ...body, paymentMethod: 'PAY_AT_COUNTER' },
    {
      'idempotency-key': key,
    },
  );
}

/** Poll one order until the saga settles. */
export async function settle(token: string, orderId: string, timeoutMs = 30_000) {
  const started = Date.now();
  for (;;) {
    const r = await call('GET', `/orders/${orderId}`, token);
    const order = r.body?.data?.order;
    if (order && !IN_FLIGHT.has(order.status)) return order;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`order ${orderId} did not settle: ${order?.status ?? r.status}`);
    }
    await sleep(500);
  }
}

export interface Fixture {
  outletId: string;
  slotIds: string[];
  serviceDate: string;
  itemId: string;
  limitedItemId: string;
}

const hhmm = new Date().getTime().toString(36);

/**
 * Creates an isolated outlet open all day with an unlimited dish and a dish with 5 portions,
 * generates its pickup windows, and returns tomorrow's windows (always bookable).
 */
export async function createFixture(admin: string, label: string): Promise<Fixture> {
  const outletId = `e2e-${label}-${hhmm}`.slice(0, 60);
  const created = await call('POST', '/outlets', admin, {
    outletId,
    name: `E2E ${label}`,
    location: 'Test block',
    openTime: '00:00',
    closeTime: '23:59',
  });
  if (created.status !== 201) throw new Error(`outlet create failed: HTTP ${created.status}`);

  const dish = async (name: string, dailyStockLimit: number | null) => {
    const r = await call('POST', '/menu', admin, {
      outletId,
      name,
      category: 'Snacks',
      pricePaise: 2500,
      isVeg: true,
      prepTimeMins: 5,
      dailyStockLimit,
    });
    if (r.status !== 201) throw new Error(`menu create failed: HTTP ${r.status}`);
    return (r.body.data.item ?? r.body.data).id as string;
  };
  const itemId = await dish('E2E Samosa', null);
  const limitedItemId = await dish('E2E Special', 5);

  // The slot service learns about the outlet from the catalog; wait until its config exists.
  const started = Date.now();
  for (;;) {
    const cfg = await call('GET', `/outlets/${outletId}/slot-config`, admin);
    if (cfg.status === 200) break;
    if (Date.now() - started > 20_000) throw new Error('slot config never appeared');
    await sleep(500);
  }
  const gen = await call('POST', `/outlets/${outletId}/slots/generate`, admin, { days: 2 });
  if (gen.status !== 200 && gen.status !== 201)
    throw new Error(`generate failed: HTTP ${gen.status}`);

  const today = await call('GET', `/outlets/${outletId}/slots`, admin);
  const tomorrow = new Date(`${today.body.meta.serviceDate}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const serviceDate = tomorrow.toISOString().slice(0, 10);
  const slots = await call('GET', `/outlets/${outletId}/slots?date=${serviceDate}`, admin);
  // The outlet is open all day, so tomorrow's first window starts at midnight (IST). Skip windows
  // that close for booking within 15 minutes, or the suite fails when it runs just before midnight.
  const slotIds = (slots.body.data as { id: string; bookable: boolean; bookingClosesAt: string }[])
    .filter((s) => s.bookable && new Date(s.bookingClosesAt).getTime() - Date.now() > 15 * 60_000)
    .map((s) => s.id);
  if (slotIds.length < 3) throw new Error('expected generated windows for tomorrow');
  return { outletId, slotIds, serviceDate, itemId, limitedItemId };
}
