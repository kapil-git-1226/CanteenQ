import { defineConfig } from 'vitest/config';

// Faults against the live Compose stack. Stops and kills real containers: disposable environments
// only. Long timeouts because every test waits for recovery.
export default defineConfig({
  test: {
    include: ['tests/fault-injection/stack/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
