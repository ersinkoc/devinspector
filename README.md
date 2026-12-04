# DevInspector 🔍

<p align="center">
  <img src="https://img.shields.io/npm/v/@oxog/devinspector.svg" alt="npm version" />
  <img src="https://img.shields.io/npm/dm/@oxog/devinspector.svg" alt="npm downloads" />
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="license" />
  <img src="https://img.shields.io/bundlephobia/minzip/@oxog/devinspector" alt="bundle size" />
</p>

A developer inspector panel for web applications: a floating widget that shows network requests, console output, performance metrics and uncaught errors while you develop. Zero runtime dependencies, framework-agnostic, ESM + CommonJS + `<script>` builds with TypeScript types.

## ✨ Features

- 🌐 **Network Monitoring** - Captures `fetch` and `XMLHttpRequest` calls (method, URL, status, duration) without touching request or response bodies, so streaming responses keep working
- 📝 **Console Capture** - Mirrors `console.log/info/warn/error/debug` into the panel; the real console still runs and its behaviour is unchanged
- ⚡ **Performance** - FPS and memory (where the browser exposes it) while the panel is open, plus your own `track()` / `markStart()` / `markEnd()` metrics and slow-request reports
- 🐛 **Error Tracking** - Uncaught errors and unhandled promise rejections, with stack traces
- 🔌 **Plugin System** - Extend functionality with custom plugins
- 🧹 **Clean teardown** - `destroy()` restores every patched API and removes all listeners, timers and DOM nodes
- 🔄 **State / DOM / Storage inspection** - accepted in `features` but **not implemented yet**

## 📦 Installation

### NPM
```bash
npm install @oxog/devinspector --save-dev
```

### Yarn
```bash
yarn add @oxog/devinspector -D
```

### CDN
```html
<script src="https://unpkg.com/@oxog/devinspector/dist/devinspector.umd.min.js"></script>
```

## 🚀 Quick Start

### ES Modules
```javascript
import DevInspector from '@oxog/devinspector';

const inspector = new DevInspector({
  enabled: process.env.NODE_ENV !== 'production'
});

// Show the inspector
inspector.show();
```

### CommonJS
```javascript
const DevInspector = require('@oxog/devinspector').default;

const inspector = new DevInspector();
```

### Script Tag
```html
<script src="https://unpkg.com/@oxog/devinspector"></script>
<script>
  // The global DevInspector is the class; named exports are static properties
  // (DevInspector.BasePlugin, DevInspector.VERSION, ...).
  const inspector = new DevInspector({ enabled: true });
  inspector.show();
</script>
```

## ⚙️ Configuration

```javascript
const inspector = new DevInspector({
  // Enable/disable the inspector.
  // Default: process.env.NODE_ENV !== 'production' (see "Production safety")
  enabled: true,
  
  // Position on screen
  position: 'bottom-right', // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  
  // Theme
  theme: 'auto', // 'dark' | 'light' | 'auto'
  
  // Keyboard shortcuts
  hotkeys: {
    toggle: 'ctrl+shift+d',
    minimize: 'ctrl+shift+m'
  },
  
  // Features to enable (state, dom and storage are not implemented yet)
  features: {
    network: true,
    console: true,
    performance: true,
    errors: true,
    state: true,
    dom: true,
    storage: true
  },
  
  // Memory limits: captured data is kept in bounded buffers (newest first)
  maxNetworkEntries: 1000,
  maxConsoleEntries: 500,
  maxErrorEntries: 100,

  // Requests slower than this (ms) are reported to onPerformanceIssue
  slowRequestThreshold: 3000,
  
  // Stack traces
  captureStackTraces: true,
  
  // Network list filters: hideAssets hides scripts/styles/images/fonts from the list
  // (they are still captured). hideCached is accepted but not implemented.
  networkFilters: {
    hideAssets: false,
    hideCached: false
  },
  
  // Callbacks
  onError: (error) => console.error(error),          // uncaught errors / unhandled rejections
  onPerformanceIssue: (issue) => console.warn(issue) // e.g. { type: 'slow-network', url, duration }
});
```

## 🛡️ Production safety

DevInspector patches `window.fetch`, `XMLHttpRequest.prototype.open/send` and the
`console` methods, and adds a widget to the page, so it should not ship to end users:

- `enabled` defaults to `process.env.NODE_ENV !== 'production'`. Bundlers that replace
  `process.env.NODE_ENV` (webpack, Vite, esbuild, Rollup) therefore turn it off in
  production builds automatically. Without such replacement (e.g. the CDN bundle) it
  defaults to **on**, so pass `enabled` explicitly there.
- When disabled, nothing is patched and no DOM is created; every method is a no-op.
- During SSR / in Node (no `window`/`document`) the inspector is inert and never throws.
- For the smallest production bundle, load it conditionally:

```javascript
if (process.env.NODE_ENV !== 'production') {
  const { default: DevInspector } = await import('@oxog/devinspector');
  new DevInspector();
}
```

DevInspector has no network component: it does not open ports, start servers or send
captured data anywhere.

## 🔧 API

### Core Methods

```javascript
// Show/hide inspector
inspector.show();
inspector.hide();
inspector.toggle();
inspector.minimize();

// Destroy inspector: restores fetch/XHR/console, removes listeners and DOM
inspector.destroy();

// Manual tracking
inspector.track('custom-metric', { value: 123 });
inspector.markStart('operation');
const ms = inspector.markEnd('operation'); // duration in ms

// Captured data
inspector.getEntries('network');   // also 'console' | 'errors' | 'metrics' (copies, newest first)
inspector.clear('console');        // or 'network' | 'errors' | 'metrics' | 'all'
inspector.toggleRecording();       // pause/resume capturing
inspector.isEnabled;               // false when disabled, without a DOM, or destroyed

// Export/import data (import validates and trims to the configured limits)
const data = inspector.export();
inspector.import(data);

// Most recently created live instance
DevInspector.getInstance();
```

### Events

```javascript
// Listen to events
inspector.on('network:request', (request) => {
  console.log('Network request:', request);
});

inspector.on('error:uncaught', (error) => {
  console.log('Uncaught error:', error);
});

// Remove listeners
const unsubscribe = inspector.on('console:log', handler);
unsubscribe(); // or inspector.off('console:log', handler);
```

Events: `network:request`, `network:response`, `network:error`, `console:log`,
`error:uncaught`, `performance:metric`, `performance:mark`, `performance:issue`,
`inspector:ready`, `inspector:show`, `inspector:hide`, `inspector:minimize`,
`inspector:destroy` and the `plugin:*` events. Logging from inside a `console:log`
listener is passed to the real console but not captured again (no recursion).

Errors thrown by your callbacks and listeners (`onError`, `onPerformanceIssue`, event
listeners, including the rejected promise of an `async` one) never break capture or
`destroy()`: they are logged to the real console as `[DevInspector] …` and not captured by
the panel. `use()` rejects when a plugin's `install()` fails.

## 🔌 Plugins

### Using Plugins

```javascript
import { MyPlugin } from './my-plugin';

await inspector.use(new MyPlugin()); // resolves once the plugin is installed
```

### Creating Plugins

```javascript
import { BasePlugin } from '@oxog/devinspector';

export class MyPlugin extends BasePlugin {
  name = 'my-plugin';
  version = '1.0.0';
  description = 'My custom plugin';
  
  async onInstall() {
    // Setup plugin
    this.events.on('network:request', this.handleRequest.bind(this));
  }
  
  onUninstall() {
    // Cleanup
  }
  
  handleRequest(request) {
    console.log('Plugin handling request:', request);
  }
}
```

## 🎯 Framework Integration

### React
```jsx
import { useEffect } from 'react';
import DevInspector from '@oxog/devinspector';

function App() {
  useEffect(() => {
    const inspector = new DevInspector();
    return () => inspector.destroy();
  }, []);
  
  return <div>Your App</div>;
}
```

### Vue
```javascript
import DevInspector from '@oxog/devinspector';

export default {
  mounted() {
    this.inspector = new DevInspector();
  },
  beforeDestroy() {
    this.inspector.destroy();
  }
}
```

### Angular
```typescript
import { Component, OnInit, OnDestroy } from '@angular/core';
import DevInspector from '@oxog/devinspector';

@Component({...})
export class AppComponent implements OnInit, OnDestroy {
  private inspector: DevInspector;
  
  ngOnInit() {
    this.inspector = new DevInspector();
  }
  
  ngOnDestroy() {
    this.inspector.destroy();
  }
}
```

## 🔒 Security

- Everything captured (URLs, console output, error messages, stacks, imported data) is
  HTML-escaped before it is rendered, so page data cannot inject markup into the panel.
- The default inspector uses no `eval()`/`new Function()` and no inline event handlers.
- Captured data stays in memory in the page; nothing is sent anywhere. Request/response
  bodies are not captured by the default inspector.
- The deprecated `OriginalDevInspector` console monitor has an `executeCommand()` that
  evaluates code with `new Function` (not CSP-compliant); do not expose it to untrusted input.

## 🌐 Browser Support

- Chrome/Edge 80+
- Firefox 75+
- Safari 13+
- Mobile browsers supported

## 📈 Performance

- ESM entry ≈16 KB gzipped (the legacy inspector's monitors are split into lazily loaded
  chunks); the UMD bundle is ≈28 KB gzipped
- Captured data lives in bounded buffers (see the `max*Entries` options)
- The panel re-renders at most once per burst of events, and only while it is visible
- The FPS loop runs only while the panel is open

## 🧓 Legacy exports

`OriginalDevInspector` (the earlier, asynchronously initialised inspector) and
`SimpleDevInspector` (a static demo panel without monitoring) are still exported for
backwards compatibility but are deprecated. [docs/API.md](docs/API.md) describes the
`OriginalDevInspector` event and storage API.

## 🤝 Contributing

Contributions are welcome! Please open an issue or pull request on GitHub. Before
submitting, run `npm run check` (lint, typecheck, tests with coverage).

## 📄 License

MIT © [Ersin Koc](https://github.com/ersinkoc)

## 🔗 Links

- [Documentation](https://github.com/ersinkoc/devinspector#readme)
- [NPM Package](https://www.npmjs.com/package/@oxog/devinspector)
- [GitHub Repository](https://github.com/ersinkoc/devinspector)
- [Report Issues](https://github.com/ersinkoc/devinspector/issues)