import { defineConfig, devices } from '@playwright/test';

const PORT = 4321;
const isCI = Boolean(process.env.CI);

/** Uses the production build in `out/`, so run `npm run build` first. */
export default defineConfig({
  testDir: 'test/browser',
  fullyParallel: true,
  forbidOnly: isCI,
  // Reported as flaky then. Machines there can be slow for a while.
  retries: isCI ? 1 : 0,
  // Everything takes several times as long when many browsers are at work, or on slow machines
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: isCI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node test/browser/server.mjs ${PORT}`,
    port: PORT,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
});
