import { defineConfig } from '@playwright/test';

const slowMoMs = Number.parseInt(process.env.PW_SLOW_MO_MS ?? '0', 10);
const browserChannel = process.env.PW_BROWSER_CHANNEL || undefined;

export default defineConfig({
  testDir: process.env.PW_TEST_DIR ?? '.',
  timeout: 90_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    channel: browserChannel,
    launchOptions: slowMoMs > 0 ? { slowMo: slowMoMs } : undefined,
  },
  reporter: [
    [process.env.PW_CUSTOM_REPORTER ?? './runtime/playwright-chat-reporter.cjs'],
    ['json', { outputFile: process.env.PW_JSON_REPORT ?? 'playwright-report/results.json' }],
    ['html', { outputFolder: process.env.PW_HTML_REPORT_DIR ?? 'playwright-report/html', open: 'never' }],
  ],
});
