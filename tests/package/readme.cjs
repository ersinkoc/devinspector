// README "CommonJS" example against the installed package.
const assert = require('node:assert/strict');
const DevInspector = require('@oxog/devinspector').default;
const { DevInspector: Named, BasePlugin, EventEmitter } = require('@oxog/devinspector');

assert.equal(typeof DevInspector, 'function');
assert.equal(Named, DevInspector);
assert.equal(typeof BasePlugin, 'function');
assert.equal(typeof EventEmitter, 'function');
const inspector = new DevInspector(); // no DOM in Node: inert, no throw
assert.equal(inspector.isEnabled, false);
inspector.destroy();
console.log('README examples ok (CJS)');
