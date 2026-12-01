import { defineConfig } from 'vitest/config';

// Runs against the live Compose stack (gateway on localhost:4000). See README: "Stack tests".
export default defineConfig({
  test: {
    include: ['tests/stack/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
