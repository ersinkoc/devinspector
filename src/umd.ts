/**
 * Entry for the browser bundles (dist/devinspector.umd*.js). The global
 * `DevInspector` is the inspector class itself, so `new DevInspector()` works
 * from a script tag; every named export is also available as a static
 * property (e.g. `DevInspector.BasePlugin`).
 */
import * as api from './index';

const DevInspector = api.default;
for (const [key, value] of Object.entries(api)) {
  if (!(key in DevInspector)) Object.defineProperty(DevInspector, key, { value, enumerable: true });
}

export default DevInspector;
