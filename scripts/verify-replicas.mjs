import { execFileSync } from 'node:child_process';

const project = process.env['CANTEENQ_TEST_PROJECT'];
if (process.env['CANTEENQ_LOAD_DISPOSABLE'] !== '1' || !project || project === 'canteenq') {
  throw new Error(
    'Set CANTEENQ_LOAD_DISPOSABLE=1 and CANTEENQ_TEST_PROJECT to a disposable Compose project.',
  );
}

const queues = {
  'slot-service': 'slot.commands.v1',
  'catalog-service': 'catalog.commands.v1',
  'order-service': 'order.events.v1',
};

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 15_000 }).trim();
}

function consumed(container, queue) {
  const metrics = docker([
    'exec',
    container,
    'node',
    '-e',
    "fetch('http://127.0.0.1:9464/metrics').then(async r => { if(!r.ok) process.exit(1); process.stdout.write(await r.text()); })",
  ]);
  const line = metrics
    .split('\n')
    .find((entry) => entry.startsWith(`messaging_consumed_total{queue="${queue}",result="ok"} `));
  return line ? Number(line.split(' ').at(-1)) : 0;
}

const replicas = [];
for (const [service, queue] of Object.entries(queues)) {
  const running = docker([
    'ps',
    '--filter',
    `label=com.docker.compose.project=${project}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
    '--format',
    '{{.Names}}',
  ])
    .split(/\r?\n/)
    .filter(Boolean);
  if (running.length !== 2) throw new Error(`Expected exactly two running ${service} replicas.`);
  replicas.push(
    ...running.map((container) => ({ container, queue, before: consumed(container, queue) })),
  );
}

execFileSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--config',
    'tests/e2e/vitest.config.ts',
    'tests/e2e/checkout.test.ts',
  ],
  { stdio: 'inherit' },
);

for (const { container, queue, before } of replicas) {
  const delta = consumed(container, queue) - before;
  if (!(delta > 0))
    throw new Error(`${container} did not consume any successful ${queue} deliveries.`);
  console.log(`${container}: ${delta} successful ${queue} deliveries during checkout tests`);
}
