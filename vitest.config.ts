import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts', 'src/umd.ts', 'scripts/**'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        // Baseline before this release was ~7% (default inspector untested). The
        // default inspector is ~95% covered; the legacy tree pulls the total down.
        // Re-based for vitest 4, whose AST-aware v8 coverage counts every branch
        // of unexecuted code: the same tests measured 63/66/76/63 under vitest 3
        // and 59.97/61.69/47.63/59 under vitest 4 (lines/functions/branches/statements).
        // Raised after the legacy WebSocket/error/UI teardown tests, which measure
        // 63.0-63.2/64.6/50.9-51.2/61.9-62.1 (async legacy paths vary slightly per run).
        lines: 62,
        functions: 64,
        branches: 50,
        statements: 61,
      },
    },
  },
});
