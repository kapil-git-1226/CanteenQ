import { defineConfig } from 'vitest/config';

// End-to-end tests need the full Compose stack running and seeded (see README: "End-to-end tests").
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
