// Browser bundles for <script> tags / CDNs. The ESM and CommonJS builds are produced by tsup.
//
// Each UMD bundle is written twice with identical code: dist/devinspector.umd*.js for
// <script> tags and CDN URLs, and dist/devinspector.umd*.cjs for the package's
// "./dist/devinspector.umd*.js" export subpaths. In this "type": "module" package a .js
// file is loaded as an ES module, which leaves a UMD bundle without exports; the .cjs
// copy is loaded as CommonJS, so import and require() return the DevInspector class.
import typescript from '@rollup/plugin-typescript';
import terser from '@rollup/plugin-terser';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
const banner = `/**
 * ${pkg.name} v${pkg.version}
 * (c) ${pkg.author}
 * Released under the ${pkg.license} License
 */`;

// Declarations for the .cjs copies (module.exports is the DevInspector class)
const declarations = `/** The UMD bundle's value: the DevInspector class, with every named export as a static property. */
import type * as api from './index.cjs';
declare const DevInspector: typeof api.default & Omit<typeof api, 'default'> & { default: typeof api.default };
export = DevInspector;
`;
const emitDeclarations = {
  name: 'umd-declarations',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'devinspector.umd.d.cts', source: declarations });
  },
};

const config = (base, minify) => ({
  input: 'src/umd.ts',
  output: ['js', 'cjs'].map((ext) => ({
    file: `dist/${base}.${ext}`,
    format: 'umd',
    name: 'DevInspector',
    exports: 'default',
    banner,
    sourcemap: true,
    inlineDynamicImports: true,
  })),
  plugins: [
    typescript({
      tsconfig: './tsconfig.json',
      compilerOptions: { noEmit: false, declaration: false, sourceMap: true, target: 'ES2018' },
      include: ['src/**/*.ts'],
    }),
    ...(minify ? [terser({ format: { comments: /^!|@license|v\d/ } })] : []),
    emitDeclarations,
  ],
});

export default [config('devinspector.umd', false), config('devinspector.umd.min', true)];
