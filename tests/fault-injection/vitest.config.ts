import { defineConfig } from 'vitest/config';

// In-process fault tests: real MongoDB and RabbitMQ, services run inside the test process. Like
// the integration suite, they need the Compose service containers stopped (README: "Checks").
export default defineConfig({
  test: {
    include: ['tests/fault-injection/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
