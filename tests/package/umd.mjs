// README "Script Tag" / CDN example against the installed UMD bundles.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { JSDOM } = createRequire(join(process.env.PACKAGE_ROOT, 'package.json'))('jsdom');
const pkg = JSON.parse(readFileSync('node_modules/@oxog/devinspector/package.json', 'utf8'));
for (const file of [pkg.unpkg, './dist/devinspector.umd.js']) {
  const dom = new JSDOM('<!doctype html><body></body>', {
    url: 'https://app.test/',
    runScripts: 'outside-only',
  });
  dom.window.eval(readFileSync(join('node_modules/@oxog/devinspector', file), 'utf8'));
  dom.window.eval('window.inspector = new DevInspector({ enabled: true }); inspector.show();');
  assert.equal(dom.window.document.querySelector('.devinspector-panel').style.display, 'flex');
  assert.equal(dom.window.eval('typeof DevInspector.BasePlugin'), 'function');
  dom.window.eval('inspector.destroy()');
  dom.window.close();
}
console.log('UMD script-tag example ok');

// The ./dist/devinspector.umd*.js export subpaths load the CommonJS copies of the bundles.
const requireFromProject = createRequire(join(process.cwd(), 'package.json'));
for (const subpath of ['dist/devinspector.umd.js', 'dist/devinspector.umd.min.js']) {
  const required = requireFromProject(`@oxog/devinspector/${subpath}`);
  const { default: imported } = await import(`@oxog/devinspector/${subpath}`);
  assert.equal(imported, required);
  assert.equal(typeof required, 'function');
  assert.equal(required.VERSION, pkg.version);
  assert.equal(typeof required.BasePlugin, 'function');
}
console.log('UMD export subpaths ok');
