import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.{ts,tsx}',
      'hooks/test/**/*.test.ts',
      'scripts/test/**/*.test.ts',
      // The vendored design system's own unit tests: tokens, contrast and the kit format.
      'vendor/*/test/**/*.test.ts',
    ],
    // These start the program: `pnpm test:engine`.
    exclude: ['**/node_modules/**', 'packages/engine-tests/**'],
    environment: 'node',
    coverage: { provider: 'v8', include: ['packages/*/src/**'] },
  },
});
