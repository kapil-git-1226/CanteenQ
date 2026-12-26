import { execFileSync } from 'node:child_process';

if (process.env['CANTEENQ_DEMO_DISPOSABLE'] !== '1') {
  throw new Error('Set CANTEENQ_DEMO_DISPOSABLE=1 when verifying a seeded disposable demo.');
}

const gateway =
  process.env['E2E_GATEWAY_URL'] ?? process.env['GATEWAY_URL'] ?? 'http://localhost:4000';
if (!['localhost', '127.0.0.1'].includes(new URL(gateway).hostname)) {
  throw new Error('The automated demo requires a loopback gateway.');
}
for (const [suite, config] of [
  ['gateway sign-in', 'tests/stack/vitest.config.ts'],
  ['checkout, kitchen, analytics and contracts', 'tests/e2e/vitest.config.ts'],
]) {
  console.log(`Verifying ${suite}`);
  execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--config', config], {
    stdio: 'inherit',
    env: { ...process.env, E2E_GATEWAY_URL: gateway, GATEWAY_URL: gateway },
  });
}
