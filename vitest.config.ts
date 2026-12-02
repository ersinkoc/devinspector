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
        // Raised after the legacy teardown, XHR and storage tests, which measure
        // 67.3-67.4/70.5/52.4-52.6/66.1-66.2 (async legacy paths vary slightly per run).
        lines: 67,
        functions: 70,
        branches: 52,
        statements: 65.5,
      },
    },
  },
});
