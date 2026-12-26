import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const executablePath = process.env['E2E_CHROME_EXECUTABLE'];

export default defineConfig({
  testDir: '.',
  timeout: 45_000,
  workers: 1,
  reporter: 'line',
  outputDir: join(tmpdir(), 'canteenq-browser-results', String(process.pid)),
  use: {
    baseURL: process.env['E2E_FRONTEND_URL'] ?? 'http://localhost:5173',
    launchOptions: executablePath ? { executablePath } : {},
  },
});
