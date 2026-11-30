// Browser bundles for <script> tags / CDNs. The ESM and CommonJS builds are produced by tsup.
import typescript from '@rollup/plugin-typescript';
import terser from '@rollup/plugin-terser';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));
const banner = `/**
 * ${pkg.name} v${pkg.version}
 * (c) ${pkg.author}
 * Released under the ${pkg.license} License
 */`;

const output = (file, minify) => ({
  input: 'src/umd.ts',
  output: { file, format: 'umd', name: 'DevInspector', exports: 'default', banner, sourcemap: true, inlineDynamicImports: true },
  plugins: [
    typescript({ tsconfig: './tsconfig.json', compilerOptions: { noEmit: false, declaration: false, sourceMap: true }, include: ['src/**/*.ts'] }),
    ...(minify ? [terser({ format: { comments: /^!|@license|v\d/ } })] : []),
  ],
});

export default [output('dist/devinspector.umd.js', false), output('dist/devinspector.umd.min.js', true)];
