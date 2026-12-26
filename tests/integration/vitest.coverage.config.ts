import { defineConfig, mergeConfig } from 'vitest/config';
import integration from './vitest.config.js';

export default mergeConfig(
  integration,
  defineConfig({
    test: {
      include: ['services/*/tests/unit/**/*.test.ts'],
      coverage: {
        enabled: true,
        provider: 'v8',
        include: ['services/*/src/domain/**/*.ts', 'services/*/src/services/**/*.ts'],
        reporter: ['text-summary', 'json-summary'],
      },
    },
  }),
);
