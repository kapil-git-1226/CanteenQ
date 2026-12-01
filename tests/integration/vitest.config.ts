import { defineConfig } from 'vitest/config';

// Integration tests need the Compose infrastructure (see README: "Integration tests").
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Real broker/DB state is shared: run files one at a time.
    fileParallelism: false,
  },
});
