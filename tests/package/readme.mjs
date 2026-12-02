// Runs the README examples against the installed package (scripts/check-package.mjs).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import DevInspector, { BasePlugin, VERSION } from '@oxog/devinspector';

// Imported in Node (SSR) the inspector is inert instead of crashing on `document`.
const ssr = new DevInspector({ enabled: true });
assert.equal(ssr.isEnabled, false);
ssr.destroy();

const { JSDOM } = createRequire(join(process.env.PACKAGE_ROOT, 'package.json'))('jsdom');
const { window } = new JSDOM('<!doctype html><body></body>', { url: 'https://app.test/' });
for (const key of ['window', 'document', 'XMLHttpRequest', 'KeyboardEvent', 'Event']) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
const baseFetch = async () => new Response('{"ok":true}', { status: 200 });
window.fetch = baseFetch;
const baseLog = console.log;

// "Quick Start" + "Configuration"
const seen = [];
class MyPlugin extends BasePlugin {
  name = 'my-plugin';
  version = '1.0.0';
  async onInstall() {
    this.events.on('network:request', (request) => seen.push(request.url));
  }
}
const issues = [];
const inspector = new DevInspector({
  enabled: process.env.NODE_ENV !== 'production',
  position: 'bottom-right',
  theme: 'auto',
  hotkeys: { toggle: 'ctrl+shift+d', minimize: 'ctrl+shift+m' },
  features: {
    network: true,
    console: true,
    performance: true,
    errors: true,
    state: true,
    dom: true,
    storage: true,
  },
  maxNetworkEntries: 1000,
  maxConsoleEntries: 500,
  captureStackTraces: true,
  networkFilters: { hideAssets: false, hideCached: false },
  onError: (error) => issues.push(error),
  onPerformanceIssue: (issue) => issues.push(issue),
});
inspector.show();
assert.equal(window.document.querySelector('.devinspector-panel').style.display, 'flex');

// "API" + "Events"
const requests = [];
const unsubscribe = inspector.on('network:request', (request) => requests.push(request));
await inspector.use(new MyPlugin());
const response = await window.fetch('/api/users');
assert.deepEqual(await response.json(), { ok: true });
unsubscribe();
assert.equal(requests.length, 1);
assert.deepEqual(seen, ['/api/users']);

inspector.track('custom-metric', { value: 123 });
inspector.markStart('operation');
assert.equal(typeof inspector.markEnd('operation'), 'number');
const data = inspector.export();
assert.equal(data.version, VERSION);
assert.equal(data.data.network[0].url, '/api/users');
inspector.import(data);

console.log('<b id="xss">x</b>');
assert.equal(window.document.getElementById('xss'), null);
inspector.toggle();
inspector.minimize();
inspector.hide();

// destroy() puts everything back
inspector.destroy();
assert.equal(window.fetch, baseFetch);
assert.equal(console.log, baseLog);
assert.equal(window.document.querySelector('.devinspector-widget'), null);
console.log('README examples ok (ESM)');
