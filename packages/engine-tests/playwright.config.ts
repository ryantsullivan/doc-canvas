import { defineConfig, devices } from '@playwright/test';

/** The tests that hold a time to a limit. */
const TIMED = 'perf.spec.ts';

/**
 * End-to-end tests of what ships: the program serving the built canvas, driven by an MCP client the way
 * Claude Code drives it. Run `pnpm build` first.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
  projects: [
    { name: 'chromium', testIgnore: TIMED, use: { ...devices['Desktop Chrome'] } },
    // After the others and one at a time: beside them, these would time how busy the machine is.
    {
      name: 'timed',
      testMatch: TIMED,
      dependencies: ['chromium'],
      fullyParallel: false,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
