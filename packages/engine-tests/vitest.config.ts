import { defineConfig } from 'vitest/config';

/** `pnpm test:engine`. These tests start the program itself, so they are not part of `pnpm test`. */
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 40_000,
    // The program looks again at what waits for Claude once a second.
    expect: { poll: { timeout: 8000, interval: 50 } },
  },
});
