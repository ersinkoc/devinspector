# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- An `async` `onError` or `onPerformanceIssue` callback that rejected caused an unhandled promise rejection, which DevInspector itself captured as a new error and passed to `onError` again, so a failing async `onError` looped. The rejection is now reported once to the real console (`[DevInspector] A DevInspector callback threw:`), like a synchronous throw.
- Event listeners (`inspector.on()` / `once()`, the exported `EventEmitter`): the rejection of an `async` listener was an unhandled promise rejection (and, for `error:uncaught`, fed back into the inspector in a loop); it is now handled like a synchronous throw. With `captureRejections: true`, an `'error'` listener that threw recursed into itself until the stack overflowed and the `RangeError` escaped `emit()`, and with no `'error'` listener the error was dropped silently; both are now logged with `console.error`. Listener errors are logged with a `[DevInspector]` prefix; in `DevInspector` they go to the real console and are no longer captured by the panel's console tab.

## [1.5.3] - 2026-12-04

### Fixed
- `OriginalDevInspector` and `SimpleDevInspector` (legacy exports): an option passed as `undefined` (forwarded unset) replaced its default. `enabled: undefined` turned the inspector off in development, `position: undefined` left `SimpleDevInspector`'s button unpositioned, and `undefined` entries in `hotkeys`, `features` or `networkFilters` of `OriginalDevInspector` dropped those defaults (e.g. the toggle hotkey). `undefined` options now keep their defaults, as in `DevInspector`.

## [1.5.2] - 2026-12-03

### Fixed
- Legacy `OriginalDevInspector`: stopping the performance monitor (on `destroy()`) left its throttled `performance:data` emission scheduled, so a pending timer fired up to 100ms later and emitted once more after the monitor had stopped. `stop()` now drops the pending emission and its timer.

## [1.5.1] - 2026-12-02

### Added
- Real-browser test suite (`npm run test:browser`, `vitest.config.browser.mts`, `tests/browser`; Vitest browser mode with Playwright's Chromium): the browser's own `fetch` (responses still readable by the app, streaming downloads, streaming uploads with `duplex: 'half'` against a local HTTP/2 server, aborts, detached calls), the `XMLHttpRequest` lifecycle (abort, `open()` on a request in flight, synchronous requests and the errors the native methods throw), legacy WebSocket capture against a local echo server, console capture, the panel showing captured markup as text (nothing in it runs), real clicks and hotkeys, and `destroy()` giving back the native `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon` and `console` methods by identity for every destroy order. It runs in the `Browser tests` workflow, not in `npm run check`; locally `PW_CHANNEL=chrome npm run test:browser` uses an installed Chrome.

### Fixed
- The minimized panel was a fixed 48px tall while its header is 52px, so the bottom of the header and of its minimize/close buttons was cut off. It is now as tall as the header.
- Legacy `OriginalDevInspector` / `XHRInterceptor`: `open(method, url, undefined)` is a synchronous request in the browser (an explicit `undefined` converts to `false`), but the inspector replaced the missing value with `true` and made it asynchronous. `open()` arguments are now passed through as given.

## [1.5.0] - 2026-12-02

### Fixed
- A plugin whose `install()` had not finished when `destroy()` ran (a plugin from the `plugins` option with `destroy()` in the same tick, as in React StrictMode or HMR cleanup, or an un-awaited `use()`) was never uninstalled, so its listeners and timers outlived the inspector. It is now uninstalled as soon as `install()` finishes, and that `use()` call rejects with "DevInspector has been destroyed".
- An `XMLHttpRequest` `send()` that throws (a second `send()` on a request in flight, or a synchronous request's network error) left the real request stuck as "pending" and gave its status to a phantom entry. The failed `send()` is now recorded as its own error entry and the request in flight keeps its own result.
- Destroying several inspectors in an order other than the reverse of creation left `window.fetch`, the `console` methods and `XMLHttpRequest.prototype.open/send` wrapped by a dead inspector after the last one was destroyed. `destroy()` now skips over such leftover wrappers, so the original APIs come back in any order.
- Calling `open()` again on an `XMLHttpRequest` whose request was still in flight (which cancels it without `abort`/`loadend` events) left that request "pending" forever, or gave it the status of the next request. It is now recorded as "Request aborted".
- Legacy `OriginalDevInspector` / `FetchInterceptor`: a `Request` with a body was only passed to the real `fetch` after the inspector had read a preview of it, so a streaming upload (`ReadableStream` body, `duplex: 'half'`) whose next chunk was not ready yet never started. The real `fetch` is now called immediately and the preview is read from a clone in the background; it stops when the request fails, and bodies that are not previewed (binary, multipart) are no longer cloned.
- Legacy `OriginalDevInspector`: `class X extends WebSocket` created plain sockets (without `X`'s methods) while the inspector was running.
- Legacy `OriginalDevInspector`: after `destroy()`, `fetch`, `XMLHttpRequest` and `WebSocket` wrappers that another script had wrapped in the meantime kept reporting traffic to the destroyed inspector; they now pass straight through.
- Legacy `OriginalDevInspector`: each uncaught error or unhandled rejection was reported several times (once by the inspector, once or twice by its error monitor through both `window.onerror`/`onunhandledrejection` and an event listener, and again when the monitor's own `console.error` echo was captured), and `destroy()` replaced a `window.onerror` / `window.onunhandledrejection` handler the app had set after the inspector started. Each is now reported once (see Changed).
- Legacy `OriginalDevInspector`: `destroy()` did not uninstall plugins. It now disables and uninstalls them (failures are logged), including a plugin whose `install()` finishes after `destroy()`; `use()` then rejects with "DevInspector has been destroyed".
- Legacy `XHRInterceptor`: every `send()` on a reused `XMLHttpRequest` added another set of listeners, so the n-th request on the same object was reported n times; a request cancelled by calling `open()` again was never reported; a second `send()` while in flight was reported as a new request. Each request now has its own listeners, removed when it ends, a request cancelled by `open()` is reported as "Request aborted", and a throwing `send()` is reported as an error.
- Legacy monitors (`FetchInterceptor`, `XHRInterceptor`, `WebSocketMonitor`, `ConsoleInterceptor`) uninstalled in an order other than the reverse of installation left a dead wrapper on `fetch`, `XMLHttpRequest`, `WebSocket` or `console`; the original APIs now come back in any order (also when mixed with the default inspector).
- `CircularStorage.removeExpired()` returned 0 when no `onEvict` callback was set, even though it removed the expired entries.
- `PluginSystem.unregister()` (used by `destroy()`) left a plugin registered and active when its `disable()` or `uninstall()` threw, so it could neither be removed nor registered again. The plugin is now removed and the error is still passed on (and reported by `destroy()`).
- `CircularStorage` with `maxSize: 0` wrote entries to a `NaN` index and kept them in memory; it now stores nothing. Negative, `NaN` or infinite sizes throw a clear `RangeError`, and fractional sizes are rounded down. The legacy `OriginalDevInspector` threw "Invalid array length" for a negative or `NaN` `maxNetworkEntries` / `maxConsoleEntries` / `maxErrorEntries`; like `DevInspector`, it now falls back to the default limit.
- Legacy error tracking threw a `ReferenceError` for unhandled-rejection events in environments without a `PromiseRejectionEvent` class (e.g. jsdom); such events are now recorded.

### Changed
- Legacy `OriginalDevInspector`: uncaught errors and unhandled rejections are emitted once, as `error:uncaught` with the error monitor's payload (`message`, `stack`, `source`, `lineno`, `colno`, ...). Previously an uncaught error produced a raw `error:uncaught` (`{ message, filename, lineno, colno, error }`) plus an `error:caught`, and a rejection produced two `error:uncaught` events. `error:caught` now only comes from `console.error` and the error monitor's `trackError()`. The inspector no longer sets `window.onerror` / `window.onunhandledrejection` (the browser console shows uncaught errors as usual again) and no longer logs `[DevInspector] Error captured:` for each captured error.

## [1.4.1] - 2026-12-02

### Fixed
- The ESM and CommonJS builds (`dist/index.js`, `dist/index.cjs`) had `process.env.NODE_ENV` replaced with `"development"` at build time, so the `enabled` default ignored the consumer's `NODE_ENV` and the inspector stayed on in production builds. The builds read `process.env.NODE_ENV` again (bundlers replace it as usual); the UMD builds were not affected.

## [1.4.0] - 2026-12-02

### Fixed
- The `./dist/devinspector.umd.js` and `./dist/devinspector.umd.min.js` export subpaths
  were UMD (CommonJS-style) files in a `"type": "module"` package, so Node and
  bundlers loaded them as ES modules with no exports (`require()` threw on Node 18/20).
  They now resolve to CommonJS copies (`dist/devinspector.umd*.cjs`, same code), so
  `import` and `require()` return the `DevInspector` class, typed by the new
  `dist/devinspector.umd.d.cts` (with `typesVersions` for `moduleResolution: "node"`).
  Loaded this way they set `module.exports` instead of the `DevInspector` global.
  The `dist/devinspector.umd*.js` files used by `<script>` tags and CDN URLs are unchanged.

### Changed
- The CommonJS build (`dist/index.cjs`) now runs in strict mode (`"use strict"`), like the
  ES module and UMD builds already did.

### Internal
- Tooling: adopted oxog-standard. Lint is ESLint 10 with typescript-eslint
  recommended-type-checked, TypeScript checks are strict; managed CI (Node 18 to 26)
  and Trusted Publishing release workflow; packed-archive checks with publint and
  Are The Types Wrong.

## [1.3.0] - 2026-11-30

### Fixed
- **Node/bundler resolution**: `main` pointed at a CommonJS file inside a `"type": "module"` package, so `import '@oxog/devinspector'` in Node threw `exports is not defined in ES module scope` and `require()` returned an empty object. The package now ships `dist/index.js` (ESM), `dist/index.cjs` (CommonJS) and separate `.d.ts` / `.d.cts` types behind an `exports` map.
- **Script-tag / CDN usage**: the UMD global `DevInspector` was a namespace object, so the documented `new DevInspector()` threw `DevInspector is not a constructor` (this also broke the bundled examples). The global is now the class, with every named export available as a static property. `unpkg`/`jsdelivr` fields point at the minified UMD bundle.
- **Options were ignored**: the default export accepted no configuration. `enabled`, `position`, `theme`, `hotkeys`, `features`, `plugins`, `maxNetworkEntries`, `maxConsoleEntries`, `captureStackTraces`, `networkFilters.hideAssets`, `onError` and `onPerformanceIssue` now work as documented. `enabled: false` previously still patched `fetch`/XHR/console and added the widget.
- **XSS**: console output, request URLs/methods, error messages and stacks were inserted into the panel as raw HTML, so e.g. `console.log('<img src=x onerror=...>')` or a fetched URL containing markup executed script. All captured values are now escaped (also in the legacy `OriginalDevInspector` UI).
- **Unbounded memory**: network requests and errors were kept forever. They are now bounded by `maxNetworkEntries` / `maxErrorEntries`, console output by `maxConsoleEntries`, and huge log messages are truncated.
- **`destroy()` left the page patched**: `window.fetch`, `XMLHttpRequest` and the console methods stayed wrapped, document/window listeners stayed attached, and the `requestAnimationFrame` loop kept running forever. `destroy()` now restores everything (without clobbering wrappers installed later by other code) and is idempotent.
- **`XMLHttpRequest` replacement**: the constructor was replaced by a plain function, breaking `instanceof XMLHttpRequest` and `XMLHttpRequest.DONE` etc. The prototype methods are wrapped instead.
- **`fetch(Request)`** was recorded as `GET [object Request]`; method and URL are now read from `Request`/`URL` inputs, and the caller's receiver and arguments are passed through unchanged.
- **README API missing**: `on`/`once`/`off`, `track`, `markStart`/`markEnd`, `use`, `export`/`import` and `DevInspector.getInstance()` did not exist on the default export; they are implemented now.
- **Performance**: every captured console message or request re-rendered the whole panel synchronously, even while hidden. Renders are now batched per microtask and skipped while the panel is closed; the FPS loop only runs while the panel is open.
- **Mounting before `<body>` exists** (script in `<head>`) threw; the widget now mounts on `DOMContentLoaded`. Constructing the inspector during SSR / in Node no longer throws.
- **Legacy `OriginalDevInspector`**:
  - never initialised in real browsers because the WebSocket monitor assigned the read-only `WebSocket.CONNECTING` constant; `show()` then retried the failing initialisation in an endless microtask loop that froze the page and re-wrapped `fetch` each time.
  - its fetch interceptor awaited the whole response body before resolving `fetch()`, so streaming responses (SSE, long polling) never resolved; bodies are now previewed from a clone in the background, capped at 64 KB.
  - a `console:log` listener that logged caused infinite recursion; `destroy()` during the asynchronous initialisation left monitors installed; each request was stored twice (on request and again on response/error); per-connection bookkeeping and WebSocket messages grew without bound; the panel's document listeners were never removed; `enabled` defaulted to off in browsers without a `process` shim.
- **`SimpleDevInspector`** used an inline `onclick` handler (blocked by CSP) and never removed its keydown listener.

### Added
- `getEntries(type)`, `clear(type)`, `toggleRecording()`/`recording`, `isEnabled`, `once()`, `VERSION`, and typed events (`DevInspectorEvents`).
- Options `maxErrorEntries` (default 100) and `slowRequestThreshold` (default 3000 ms); slow requests emit `performance:issue` and call `onPerformanceIssue`.
- "Production safety" documentation.

### Changed
- `enabled` now defaults to `process.env.NODE_ENV !== 'production'` for the default inspector, so production builds no longer show the widget unless `enabled: true` is passed. Without a `NODE_ENV` replacement (CDN bundle) it defaults to on.
- Importing the package no longer assigns `window.EnhancedDevInspector`; use the `EnhancedDevInspector` export (or `DevInspector.EnhancedDevInspector` from the UMD global).
- `use()` returns a promise that resolves once the plugin is installed.
- The panel header shows the real package version (it was hard-coded to 1.1.0).
- Deep imports are limited by the new `exports` map to `.`, `./package.json` and the two UMD bundles (`./dist/devinspector.umd.js`, `./dist/devinspector.umd.min.js`). The old `dist/devinspector.esm.js` / `dist/devinspector.cjs.js` files are gone.
- Build moved to tsup (ESM/CJS/types) plus Rollup (UMD); tests to Vitest; lint to ESLint 9.

### Deprecated
- `OriginalDevInspector` and `SimpleDevInspector`; use the default export.

## [1.2.0] - 2025-07-01

### Added
- **Enhanced Examples**: Completely recreated all framework examples from scratch
- **Responsive Layouts**: Added fullwidth and bottom-sidebar positioning options
- **Layout Controls**: Interactive layout switching in all examples
- **Framework Demos**: Comprehensive React, Vue, Angular, and Vanilla JS demonstrations

### Enhanced
- **Simple Example**: Interactive demo with performance metrics and real-time updates
- **React Example**: Modern hooks, state management, and component lifecycle monitoring  
- **Vue Example**: Composition API, reactivity system, and Vue 3 integration
- **Angular Example**: Service architecture, dependency injection patterns
- **Vanilla JS Example**: Advanced ES6+ features, Canvas API demos, and performance testing

### UI/UX Improvements
- **6 Layout Options**: bottom-right, bottom-sidebar, fullwidth, top-left, top-right, bottom-left
- **Responsive Design**: CSS transitions and viewport-aware positioning
- **Interactive Controls**: Live layout switching with visual feedback
- **Framework-Specific Styling**: Tailored themes for each framework example

### Developer Experience
- **Production Build**: Optimized bundles with proper error handling
- **Code Quality**: All ESLint and TypeScript errors resolved
- **Performance**: Enhanced build system with source maps and minification

## [1.0.0] - 2025-07-01

### Added
- Initial release of DevInspector
- Zero-dependency developer debugging tool
- Framework-agnostic design
- TypeScript support with full type definitions

#### Core Features
- **Event System**: Type-safe event emitter with max listeners and error handling
- **Plugin Architecture**: Extensible plugin system with lifecycle management
- **Storage Management**: Circular and indexed storage with memory-efficient operations
- **Utility Functions**: Comprehensive utilities for debugging and development

#### Network Monitoring
- **Fetch Interceptor**: Complete interception of Fetch API calls
- **XHR Interceptor**: XMLHttpRequest monitoring with progress tracking
- **WebSocket Monitor**: Real-time WebSocket connection and message tracking
- **Beacon Support**: navigator.sendBeacon interception
- **Request Analysis**: Timing, size calculation, cache detection
- **Error Handling**: Network error capture and reporting

#### Console Enhancement
- **Method Interception**: All console methods (log, warn, error, info, debug, trace, table, group, etc.)
- **Stack Trace Capture**: Automatic stack trace generation for errors and warnings
- **Object Formatting**: Pretty printing with circular reference handling
- **Command Execution**: Interactive console with command history
- **Log Filtering**: Advanced filtering by level, content, and source
- **Export Support**: JSON and text export formats

#### Performance Monitoring
- **FPS Monitoring**: Real-time frame rate tracking with dropped frame detection
- **Memory Tracking**: JavaScript heap usage monitoring (Chrome only)
- **Web Vitals**: FCP, LCP, FID, CLS, TTFB, INP metrics collection
- **Long Task Detection**: Tasks >50ms with attribution information
- **Resource Timing**: Automatic resource performance analysis
- **Custom Metrics**: Manual performance marking and measuring

#### Error Tracking
- **Global Error Handling**: Uncaught exceptions and promise rejections
- **Error Grouping**: Intelligent error clustering by similarity
- **Stack Enhancement**: Source map support for production debugging
- **Ignore Patterns**: Configurable error filtering
- **Error Analytics**: Statistics and frequency analysis

#### User Interface
- **Floating Widget**: Draggable, dockable widget with error notifications
- **Main Panel**: Resizable, draggable inspector panel
- **Tabbed Interface**: Network, Console, Performance, and Errors tabs
- **Dark/Light Themes**: Automatic theme detection and manual override
- **Responsive Design**: Mobile-friendly interface
- **Keyboard Shortcuts**: Customizable hotkeys (Ctrl+Shift+D to toggle)

#### Build System
- **Multiple Formats**: ESM, CommonJS, and UMD builds
- **TypeScript Compilation**: Full type definitions included
- **Source Maps**: Available for all builds
- **Bundle Optimization**: Minified versions with size limits
- **Tree Shaking**: Dead code elimination support

#### Developer Experience
- **Zero Configuration**: Works out of the box
- **Production Detection**: Automatically disabled in production
- **Framework Integration**: Examples for React, Vue, Angular
- **CDN Support**: Available via jsDelivr and unpkg
- **Comprehensive Examples**: Multiple usage scenarios

### Technical Specifications
- **Bundle Size**: <16KB initial bundle (gzipped)
- **Performance**: <1ms overhead for network interception
- **Browser Support**: Chrome 80+, Firefox 75+, Safari 13+
- **Memory Management**: Automatic cleanup and circular buffers
- **Security**: XSS prevention, CSP compliance, input sanitization

### Documentation
- Complete API documentation
- Plugin development guide
- Framework integration examples
- Performance optimization tips
- Troubleshooting guide

### Testing
- Unit tests for core functionality
- Integration tests for interceptors
- End-to-end tests with Playwright
- Cross-browser testing
- Performance benchmarks

---

## Future Releases

### Planned Features
- State management integration (Redux, Vuex, MobX)
- DOM mutation monitoring
- Storage inspection (localStorage, IndexedDB, cookies)
- Session recording
- Heat map generation
- A/B test detection
- Custom chart rendering
- Remote configuration
- Team collaboration features
- AI-powered insights

---

For upgrade instructions and breaking changes, see the [Migration Guide](docs/MIGRATION.md).