import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2018',
  // 'neutral', not 'browser': esbuild's browser platform replaces
  // process.env.NODE_ENV with "development", which kept the inspector enabled
  // in consumers' production builds (src/core/env.ts reads it at runtime).
  platform: 'neutral',
  outDir: 'dist',
});
