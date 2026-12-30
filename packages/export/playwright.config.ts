import { defineConfig } from '@playwright/test';

/** End-to-end checks of the exported page: `pnpm exec playwright test -c packages/export`. */
export default defineConfig({
  testDir: 'e2e',
  outputDir: '../../test-results/export',
  use: {
    browserName: 'chromium',
    trace: 'off',
    acceptDownloads: true,
    // A machine with its own Chromium (no `playwright install`) can point at it, with the same
    // variable as the other suites (`PW_CHROMIUM` is still read, as it was first).
    ...((process.env.PW_CHROMIUM_PATH ?? process.env.PW_CHROMIUM)
      ? {
          launchOptions: {
            executablePath: process.env.PW_CHROMIUM_PATH ?? process.env.PW_CHROMIUM,
          },
        }
      : {}),
  },
  reporter: 'list',
});
