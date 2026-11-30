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
        lines: 60,
        functions: 63,
        branches: 72,
        statements: 60,
      },
    },
  },
});
