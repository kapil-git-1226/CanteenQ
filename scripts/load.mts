import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { call, checkout, createFixture, GATEWAY, login, settle } from '../tests/e2e/helpers.js';

const project = process.env['CANTEENQ_TEST_PROJECT'];
if (process.env['CANTEENQ_LOAD_DISPOSABLE'] !== '1' || !project || project === 'canteenq') {
  throw new Error(
    'Set CANTEENQ_LOAD_DISPOSABLE=1 and CANTEENQ_TEST_PROJECT to a seeded disposable Compose project.',
  );
}
const target = new URL(GATEWAY);
if (!['localhost', '127.0.0.1'].includes(target.hostname)) {
  throw new Error('The load runner requires a local gateway.');
}
const publishedGateway = execFileSync(
  'docker',
  ['compose', '-p', project, 'port', 'api-gateway', '4000'],
  {
    encoding: 'utf8',
    timeout: 10_000,
  },
).trim();
if (
  !target.port ||
  !publishedGateway.split(/\r?\n/).every((address) => address.endsWith(`:${target.port}`))
) {
  throw new Error('E2E_GATEWAY_URL must target the disposable project gateway port.');
}

const admin = await login('admin@canteenq.local');
const student = await login('student1@canteenq.local');
const fixture = await createFixture(admin, 'load');
const email = `load-${randomUUID().slice(0, 8)}@e2e.test`;
const password = `Load-${randomUUID()}9`;
const provision = await call('POST', '/admin/staff', admin, {
  email,
  password,
  name: 'Load Kitchen',
  outletId: fixture.outletId,
});
if (provision.status !== 201) throw new Error(`Staff fixture returned HTTP ${provision.status}`);
const auth = await call('POST', '/auth/login', null, { email, password });
if (auth.status !== 200) throw new Error(`Staff login returned HTTP ${auth.status}`);
const staff = auth.body.data.accessToken as string;
const slotId = fixture.slotIds[0]!;
const kitchenSlots = fixture.slotIds.slice(1, 13);
if (kitchenSlots.length !== 12)
  throw new Error('Need 12 bookable windows for the kitchen workload.');
const orderIds = await Promise.all(
  kitchenSlots.map(async (slot) => {
    const reply = await checkout(student, {
      outletId: fixture.outletId,
      slotId: slot,
      items: [{ menuItemId: fixture.itemId, qty: 1 }],
    });
    if (reply.status !== 202) throw new Error(`Kitchen fixture returned HTTP ${reply.status}`);
    const id = reply.body.data.orderId as string;
    if ((await settle(student, id, 60_000)).status !== 'PLACED') {
      throw new Error('Kitchen fixture did not place.');
    }
    return id;
  }),
);

const result = spawnSync(
  'docker',
  [
    'run',
    '--rm',
    '--network',
    `${project}_default`,
    '--mount',
    `type=bind,source=${resolve('tests/load')},target=/load,readonly`,
    '--env',
    'CANTEENQ_LOAD_FIXTURE',
    'grafana/k6:0.57.0',
    'run',
    '--quiet',
    '/load/profile.js',
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      CANTEENQ_LOAD_FIXTURE: JSON.stringify({
        ...fixture,
        slotId,
        orderIds,
        student,
        staff,
        keyPrefix: randomUUID().slice(0, 24),
        api: 'http://api-gateway:4000/api/v1',
      }),
    },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
