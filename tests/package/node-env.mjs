// The published builds must read process.env.NODE_ENV at runtime (or let the
// consumer's bundler replace it). esbuild's browser platform used to bake in
// "development", which kept the inspector enabled in production builds.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = dirname(require.resolve('@oxog/devinspector'));
const files = readdirSync(dist).filter((name) => /\.(c?js)$/.test(name) && !name.includes('.min.'));
const reads = files.filter((name) =>
  readFileSync(join(dist, name), 'utf8').includes('return process.env.NODE_ENV')
);
assert.ok(
  reads.length >= 3,
  `expected the ESM, CJS and UMD builds to read process.env.NODE_ENV, found: ${reads.join(', ')}`
);
for (const name of files) {
  assert.doesNotMatch(
    readFileSync(join(dist, name), 'utf8'),
    /return "development"/,
    `${name} has NODE_ENV baked in`
  );
}
console.log('NODE_ENV kept in the builds ok');
