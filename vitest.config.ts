import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'doc-canvas',
          include: [
            'packages/*/test/**/*.test.ts',
            'packages/*/src/**/*.test.{ts,tsx}',
            'hooks/test/**/*.test.ts',
            'scripts/test/**/*.test.ts',
          ],
          // These start the program: `pnpm test:engine`.
          exclude: ['**/node_modules/**', 'packages/engine-tests/**'],
          environment: 'node',
        },
      },
      {
        // The vendored design system's own unit tests: tokens, contrast and the kit format.
        test: {
          name: 'canvas-design',
          include: ['vendor/canvas-design/test/**/*.test.ts'],
          environment: 'node',
          pool: 'forks',
          setupFiles: ['scripts/test/in-design.ts'],
        },
      },
    ],
    coverage: { provider: 'v8', include: ['packages/*/src/**'] },
  },
});
