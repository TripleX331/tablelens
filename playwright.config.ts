import { defineConfig } from '@playwright/test';

// TableLens QA — Playwright configuration.
// Real app only (http://127.0.0.1:5173); no dev harness. One worker.
// Local runs never retry; CI gets a single retry as a safety net for timing flakes.
// Run: pnpm exec playwright test   (or: node node_modules/@playwright/test/cli.js test)
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: false,
  reporter: [
    ['list'],
    ['json', { outputFile: 'artifacts/qa/playwright-results.json' }],
    ['html', { outputFolder: 'artifacts/qa/playwright-report', open: 'never' }],
  ],
  outputDir: 'artifacts/qa/test-results',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    headless: true,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: 'off',
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
  },
  webServer: {
    // Reuse the dev server the Lead runs; otherwise boot Vite with the same runtime.
    command: `${JSON.stringify(process.execPath)} node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173`,
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
  projects: [{ name: 'chrome', use: { channel: 'chrome' } }],
});
