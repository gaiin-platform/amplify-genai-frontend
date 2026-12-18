import path from 'path';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Restores jsdom's localStorage/sessionStorage on Node versions whose experimental global shadows it.
    setupFiles: ['./test/setup-storage.ts'],
    // e2e/ holds Playwright specs (run with `npx playwright test` from e2e/), not Vitest tests.
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
  // tsconfig sets jsx: "preserve" for Next.js; force transform for tests.
  oxc: {
    jsx: { runtime: 'automatic' },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
});
