import { defineConfig } from 'vitest/config';

// Concurrency tests hammer one real MongoDB replica set from many parallel transactions.
// They need the Compose infrastructure (see README: "Integration tests").
export default defineConfig({
  test: {
    include: ['tests/concurrency/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
