import { defineConfig } from '@playwright/test';

// E2E runs against the built app (npm run build first). By default it starts the server itself in simulated mode,
// so the tests need no API key and are deterministic. Set E2E_BASE_URL to test an already running or deployed server.
const external = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: external ?? 'http://127.0.0.1:8098',
    // The installed Chrome: no browser download needed. Override with E2E_CHANNEL=msedge, or empty for Playwright's own Chromium.
    channel: process.env.E2E_CHANNEL === undefined ? 'chrome' : process.env.E2E_CHANNEL || undefined,
    headless: true,
    viewport: { width: 1280, height: 760 },
    trace: 'retain-on-failure',
  },
  webServer: external
    ? undefined
    : {
        command: 'node dist/server/index.js',
        env: { FEED_MODE: 'replay', PORT: '8098', HOST: '127.0.0.1', NODE_ENV: 'test' },
        url: 'http://127.0.0.1:8098/healthz',
        reuseExistingServer: false,
        timeout: 30_000,
      },
});
