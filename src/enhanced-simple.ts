/**
 * DevInspector - the default inspector: floating widget plus a panel with
 * Network, Console, Performance and Errors tabs.
 *
 * Everything it patches (window.fetch, XMLHttpRequest.prototype.open/send,
 * console methods) is restored by destroy(). Captured data is kept in bounded
 * buffers and every captured value is HTML-escaped before it is rendered.
 */

import type { DevInspectorConfig, InspectorPosition, PerformanceIssue } from './core/config';
import {
  defaultEnabled,
  escapeHtml,
  hasDom,
  isPromiseLike,
  normalizeLimit as limit,
} from './core/env';
import { EventEmitter } from './core/event-emitter';
import { restorePatch } from './core/patches';
import { PluginSystem, type Plugin } from './core/plugin-system';
import { VERSION } from './version';

export interface InspectorNetworkEntry {
  id: string;
  type: 'fetch' | 'xhr';
  url: string;
  method: string;
  /** HTTP status, `'pending'` while in flight, or `'error'` when the request failed. */
  status: number | 'pending' | 'error';
  /** Epoch milliseconds when the request started. */
  timestamp: number;
  duration?: number;
  error?: string;
}

export interface InspectorConsoleEntry {
  id: string;
  level: ConsoleMethod;
  message: string;
  timestamp: number;
}

export interface InspectorErrorEntry {
  id: string;
  type: 'JavaScript Error' | 'Promise Rejection';
  message: string;
  timestamp: number;
  stack?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
}

export interface InspectorMetricEntry {
  id: string;
  name: string;
  /** Present for `track()` calls. */
  data?: unknown;
  /** Present for `markStart()`/`markEnd()` measurements. */
  duration?: number;
  timestamp: number;
}

export interface InspectorExport {
  version: string;
  timestamp: number;
  data: {
    network: InspectorNetworkEntry[];
    console: InspectorConsoleEntry[];
    errors: InspectorErrorEntry[];
    metrics: InspectorMetricEntry[];
  };
}

export interface DevInspectorEvents {
  'inspector:ready': void;
  'inspector:show': void;
  'inspector:hide': void;
  'inspector:minimize': boolean;
  'inspector:destroy': void;
  'network:request': InspectorNetworkEntry;
  'network:response': InspectorNetworkEntry;
  'network:error': InspectorNetworkEntry;
  'console:log': InspectorConsoleEntry;
  'error:uncaught': InspectorErrorEntry;
  'performance:metric': InspectorMetricEntry;
  'performance:mark': InspectorMetricEntry;
  'performance:issue': PerformanceIssue;
  'plugin:registered': { name: string; version: string };
  'plugin:unregistered': { name: string };
  'plugin:enabled': { name: string };
  'plugin:disabled': { name: string };
  [event: string]: unknown;
}

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug';
type TabId = 'network' | 'console' | 'performance' | 'errors';
type AnyFunction = (...args: any[]) => unknown;

interface ResolvedConfig {
  enabled: boolean;
  position: InspectorPosition;
  theme: 'dark' | 'light';
  hotkeys: { toggle: string; minimize: string };
  features: { network: boolean; console: boolean; performance: boolean; errors: boolean };
  maxNetworkEntries: number;
  maxConsoleEntries: number;
  maxErrorEntries: number;
  captureStackTraces: boolean;
  hideAssets: boolean;
  slowRequestThreshold: number;
  onError?: (error: Error) => void;
  onPerformanceIssue?: (issue: PerformanceIssue) => void;
}

interface Patch {
  target: object;
  key: string;
  original: unknown;
  replacement: unknown;
}

interface XhrState {
  method: string;
  url: string;
  entry?: InspectorNetworkEntry;
  start?: number;
  failure?: string;
  /** Closes the entry of the request in flight when open() terminates it. */
  terminate?: () => void;
}

const CONSOLE_METHODS: ConsoleMethod[] = ['log', 'info', 'warn', 'error', 'debug'];
const MAX_MESSAGE_LENGTH = 10_000;
const MAX_METRIC_ENTRIES = 500;
const ASSET_PATTERN =
  /\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|otf|eot)(?:[?#]|$)/i;
const POSITIONS: InspectorPosition[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

const PALETTES = {
  dark: {
    bg: '#1a1a1a',
    header: '#262626',
    toolbar: '#1e1e1e',
    border: '#333',
    row: '#2a2a2a',
    text: '#e4e4e7',
    muted: '#9ca3af',
    code: '#0f0f0f',
  },
  light: {
    bg: '#ffffff',
    header: '#f3f4f6',
    toolbar: '#f9fafb',
    border: '#d1d5db',
    row: '#e5e7eb',
    text: '#111827',
    muted: '#4b5563',
    code: '#f3f4f6',
  },
};

let idCounter = 0;
function nextId(): string {
  idCounter = (idCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function normalizeCombo(combo: unknown): string {
  if (typeof combo !== 'string') return '';
  const parts = combo
    .toLowerCase()
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  const key = parts.filter(
    (part) => !['ctrl', 'control', 'alt', 'shift', 'meta', 'cmd'].includes(part)
  );
  if (key.length !== 1) return '';
  const has = (...names: string[]) => names.some((name) => parts.includes(name));
  return [
    has('ctrl', 'control') && 'ctrl',
    has('alt') && 'alt',
    has('shift') && 'shift',
    has('meta', 'cmd') && 'meta',
    key[0],
  ]
    .filter(Boolean)
    .join('+');
}

function eventCombo(event: KeyboardEvent): string {
  if (typeof event.key !== 'string') return '';
  return [
    event.ctrlKey && 'ctrl',
    event.altKey && 'alt',
    event.shiftKey && 'shift',
    event.metaKey && 'meta',
    event.key.toLowerCase(),
  ]
    .filter(Boolean)
    .join('+');
}

function truncate(text: string): string {
  return text.length > MAX_MESSAGE_LENGTH
    ? `${text.slice(0, MAX_MESSAGE_LENGTH)}… (${text.length - MAX_MESSAGE_LENGTH} more characters)`
    : text;
}

function stringifyArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (arg !== null && typeof arg === 'object') {
    const seen = new WeakSet<object>();
    try {
      const json = JSON.stringify(
        arg,
        (_key, value: unknown) => {
          if (typeof value === 'bigint') return `${value}n`;
          if (value !== null && typeof value === 'object') {
            if (seen.has(value)) return '[Circular]';
            seen.add(value);
          }
          return value;
        },
        2
      );
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- fallback for values JSON cannot represent
      return json === undefined ? String(arg) : json;
    } catch {
      try {
        // eslint-disable-next-line @typescript-eslint/no-base-to-string -- last-resort text for unserialisable objects
        return String(arg);
      } catch {
        return '[object]';
      }
    }
  }
  try {
    return String(arg);
  } catch {
    return '[unprintable]';
  }
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    const candidate = input as { url?: unknown; href?: unknown };
    if (typeof candidate.url === 'string') return candidate.url; // Request
    if (typeof candidate.href === 'string') return candidate.href; // URL / Location
  }
  return String(input);
}

function requestMethod(input: unknown, init: unknown): string {
  const fromInit =
    init && typeof init === 'object' ? (init as { method?: unknown }).method : undefined;
  if (typeof fromInit === 'string' && fromInit) return fromInit.toUpperCase();
  const fromRequest =
    input && typeof input === 'object' ? (input as { method?: unknown }).method : undefined;
  if (typeof fromRequest === 'string' && fromRequest) return fromRequest.toUpperCase();
  return 'GET';
}

/** The inspector's emitter: listener errors go to the inspector's own report. */
class InspectorEvents extends EventEmitter<DevInspectorEvents> {
  constructor(private readonly report: (event: string, error: unknown) => void) {
    super({ maxListeners: 100 });
  }

  protected override reportListenerError(event: keyof DevInspectorEvents, error: unknown): void {
    this.report(String(event), error);
  }
}

export class EnhancedDevInspector {
  private static instances: EnhancedDevInspector[] = [];

  private readonly config: ResolvedConfig;
  // Listener errors go to the unpatched console like callback errors (never captured again)
  private readonly events: EventEmitter<DevInspectorEvents> = new InspectorEvents((event, error) =>
    this.reportInternal(`Error in event listener for "${event}"`, error)
  );
  private readonly pluginSystem: PluginSystem;
  private readonly active: boolean;

  private network: InspectorNetworkEntry[] = [];
  private consoleEntries: InspectorConsoleEntry[] = [];
  private errors: InspectorErrorEntry[] = [];
  private metrics: InspectorMetricEntry[] = [];
  private performanceStats: {
    fps: number;
    memory: { used: number; total: number; limit: number } | null;
  } = { fps: 0, memory: null };

  private isRecording = true;
  private isVisible = false;
  private isMinimized = false;
  private destroyed = false;
  private capturing = false;
  private renderQueued = false;
  private activeTab: TabId = 'network';
  private selectedRequestId: string | null = null;

  private widget: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private patches: Patch[] = [];
  private cleanups: (() => void)[] = [];
  private rafId: number | null = null;
  private readonly marks = new Map<string, number>();
  private readonly xhrState = new WeakMap<XMLHttpRequest, XhrState>();

  constructor(config: DevInspectorConfig = {}) {
    this.config = EnhancedDevInspector.resolveConfig(config ?? {});
    this.active = this.config.enabled && hasDom();
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    this.pluginSystem = new PluginSystem({
      inspector: this,
      storage: {
        get network() {
          return self.getEntries('network');
        },
        get console() {
          return self.getEntries('console');
        },
        get errors() {
          return self.getEntries('errors');
        },
        get metrics() {
          return self.getEntries('metrics');
        },
      },
      events: this.events,
      config: this.config,
    });

    if (!this.active) return;

    EnhancedDevInspector.instances.push(this);
    if (this.config.features.network) {
      this.interceptFetch();
      this.interceptXHR();
    }
    if (this.config.features.console) this.interceptConsole();
    if (this.config.features.errors) this.interceptErrors();
    this.setupHotkeys();
    this.mountWhenReady();

    for (const plugin of config.plugins ?? []) {
      this.use(plugin).catch((error) => {
        // After destroy() the plugin was uninstalled again; nothing to report.
        if (!this.destroyed) this.reportInternal('Failed to register plugin', error);
      });
    }
    this.events.emit('inspector:ready');
  }

  /** The most recently created inspector that is still alive, if any. */
  static getInstance(): EnhancedDevInspector | null {
    const { instances } = EnhancedDevInspector;
    return instances.length > 0 ? instances[instances.length - 1]! : null;
  }

  private static resolveConfig(config: DevInspectorConfig): ResolvedConfig {
    const features = config.features ?? {};
    const theme = config.theme === 'light' || config.theme === 'dark' ? config.theme : 'auto';
    const prefersDark = (() => {
      try {
        return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
          : true;
      } catch {
        return true;
      }
    })();
    const hotkeys = config.hotkeys ?? {};
    return {
      enabled: typeof config.enabled === 'boolean' ? config.enabled : defaultEnabled(),
      position: POSITIONS.includes(config.position as InspectorPosition)
        ? (config.position as InspectorPosition)
        : 'bottom-right',
      theme: theme === 'auto' ? (prefersDark ? 'dark' : 'light') : theme,
      hotkeys: {
        toggle: normalizeCombo(hotkeys.toggle ?? 'ctrl+shift+d'),
        minimize: normalizeCombo(hotkeys.minimize ?? 'ctrl+shift+m'),
      },
      features: {
        network: features.network !== false,
        console: features.console !== false,
        performance: features.performance !== false,
        errors: features.errors !== false,
      },
      maxNetworkEntries: limit(config.maxNetworkEntries, 1000),
      maxConsoleEntries: limit(config.maxConsoleEntries, 500),
      maxErrorEntries: limit(config.maxErrorEntries, 100),
      captureStackTraces: config.captureStackTraces !== false,
      hideAssets: config.networkFilters?.hideAssets === true,
      slowRequestThreshold: limit(config.slowRequestThreshold, 3000),
      onError: typeof config.onError === 'function' ? config.onError : undefined,
      onPerformanceIssue:
        typeof config.onPerformanceIssue === 'function' ? config.onPerformanceIssue : undefined,
    };
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /** True when the inspector is running (enabled, in a browser, not destroyed). */
  get isEnabled(): boolean {
    return this.active && !this.destroyed;
  }

  show(): void {
    if (!this.isEnabled) return;
    this.isVisible = true;
    if (this.panel) this.panel.style.display = 'flex';
    if (this.widget) this.widget.style.display = 'none';
    this.render();
    this.startPerformanceLoop();
    this.events.emit('inspector:show');
  }

  hide(): void {
    if (!this.isEnabled) return;
    this.isVisible = false;
    if (this.panel) this.panel.style.display = 'none';
    if (this.widget) this.widget.style.display = 'flex';
    this.stopPerformanceLoop();
    this.events.emit('inspector:hide');
  }

  toggle(): void {
    if (this.isVisible) this.hide();
    else this.show();
  }

  /** Collapses the panel to its header (or expands it again). */
  minimize(): void {
    if (!this.isEnabled) return;
    this.isMinimized = !this.isMinimized;
    // Minimized, the panel is as tall as its header (a fixed height clipped it).
    if (this.panel) this.panel.style.height = this.isMinimized ? 'auto' : '650px';
    this.render();
    this.events.emit('inspector:minimize', this.isMinimized);
  }

  clear(type: 'network' | 'console' | 'errors' | 'metrics' | 'all' = 'all'): void {
    if (type === 'network' || type === 'all') {
      this.network = [];
      this.selectedRequestId = null;
    }
    if (type === 'console' || type === 'all') this.consoleEntries = [];
    if (type === 'errors' || type === 'all') this.errors = [];
    if (type === 'metrics' || type === 'all') this.metrics = [];
    this.scheduleRender();
  }

  /** Pauses or resumes capturing. Patched APIs keep working either way. */
  toggleRecording(): boolean {
    this.isRecording = !this.isRecording;
    this.scheduleRender();
    return this.isRecording;
  }

  get recording(): boolean {
    return this.isRecording;
  }

  /** Returns a copy of the captured entries, newest first. */
  getEntries(type: 'network'): InspectorNetworkEntry[];
  getEntries(type: 'console'): InspectorConsoleEntry[];
  getEntries(type: 'errors'): InspectorErrorEntry[];
  getEntries(type: 'metrics'): InspectorMetricEntry[];
  getEntries(type: 'network' | 'console' | 'errors' | 'metrics'): unknown[] {
    switch (type) {
      case 'network':
        return this.network.map((entry) => ({ ...entry }));
      case 'console':
        return this.consoleEntries.map((entry) => ({ ...entry }));
      case 'errors':
        return this.errors.map((entry) => ({ ...entry }));
      default:
        return this.metrics.map((entry) => ({ ...entry }));
    }
  }

  /** Records a custom metric and emits `performance:metric`. */
  track(name: string, data?: unknown): void {
    if (!this.isEnabled) return;
    const entry: InspectorMetricEntry = {
      id: nextId(),
      name: String(name),
      data,
      timestamp: Date.now(),
    };
    this.pushBounded(this.metrics, entry, MAX_METRIC_ENTRIES);
    this.emitSafely('performance:metric', entry);
    this.scheduleRender();
  }

  markStart(name: string): void {
    if (!this.isEnabled) return;
    this.marks.set(String(name), performance.now());
    try {
      performance.mark?.(`devinspector-${name}-start`);
    } catch {
      // User Timing is optional; the duration is measured with performance.now().
    }
  }

  /** Ends a measurement started with markStart() and returns its duration in ms. */
  markEnd(name: string): number | undefined {
    if (!this.isEnabled) return undefined;
    const key = String(name);
    const start = this.marks.get(key);
    if (start === undefined) return undefined;
    this.marks.delete(key);
    const duration = performance.now() - start;
    try {
      performance.mark?.(`devinspector-${key}-end`);
      performance.measure?.(
        `devinspector-${key}`,
        `devinspector-${key}-start`,
        `devinspector-${key}-end`
      );
    } catch {
      // See markStart().
    }
    const entry: InspectorMetricEntry = {
      id: nextId(),
      name: key,
      duration,
      timestamp: Date.now(),
    };
    this.pushBounded(this.metrics, entry, MAX_METRIC_ENTRIES);
    this.emitSafely('performance:mark', entry);
    this.scheduleRender();
    return duration;
  }

  /** Installs a plugin. Resolves once the plugin's install() has finished. */
  use(plugin: Plugin): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error('DevInspector has been destroyed'));
    return this.pluginSystem.register(plugin).then(async () => {
      if (!this.destroyed) return;
      // destroy() ran while install() was pending and could not see the plugin yet.
      await this.pluginSystem
        .unregister(plugin.name)
        .catch((error) =>
          this.reportInternal(`Failed to uninstall plugin "${plugin.name}"`, error)
        );
      throw new Error('DevInspector has been destroyed');
    });
  }

  on<K extends keyof DevInspectorEvents & string>(
    event: K,
    listener: (data: DevInspectorEvents[K]) => void
  ): () => void {
    return this.events.on(event, listener);
  }

  once<K extends keyof DevInspectorEvents & string>(
    event: K,
    listener: (data: DevInspectorEvents[K]) => void
  ): () => void {
    return this.events.once(event, listener);
  }

  off<K extends keyof DevInspectorEvents & string>(
    event: K,
    listener?: (data: DevInspectorEvents[K]) => void
  ): void {
    this.events.off(event, listener);
  }

  /** Serialisable snapshot of everything captured so far. */
  export(): InspectorExport {
    return {
      version: VERSION,
      timestamp: Date.now(),
      data: {
        network: this.getEntries('network'),
        console: this.getEntries('console'),
        errors: this.getEntries('errors'),
        metrics: this.getEntries('metrics'),
      },
    };
  }

  /**
   * Loads a snapshot produced by export(), replacing the current data. Entries
   * are validated field by field and trimmed to the configured limits.
   */
  import(snapshot: unknown): void {
    const data =
      snapshot && typeof snapshot === 'object' ? (snapshot as { data?: unknown }).data : undefined;
    if (!data || typeof data !== 'object')
      throw new TypeError('DevInspector.import() expects an object produced by export()');
    const source = data as Record<string, unknown>;
    const list = (value: unknown): Record<string, unknown>[] =>
      Array.isArray(value)
        ? value.filter(
            (item): item is Record<string, unknown> => !!item && typeof item === 'object'
          )
        : [];
    const str = (value: unknown, fallback = ''): string =>
      typeof value === 'string' ? value : fallback;
    const num = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;

    this.network = list(source.network)
      .slice(0, this.config.maxNetworkEntries)
      .map((item) => ({
        id: str(item.id, nextId()),
        type: item.type === 'xhr' ? 'xhr' : 'fetch',
        url: str(item.url),
        method: str(item.method, 'GET'),
        status:
          typeof item.status === 'number'
            ? item.status
            : item.status === 'pending'
              ? 'pending'
              : 'error',
        timestamp: num(item.timestamp) ?? Date.now(),
        duration: num(item.duration),
        error: typeof item.error === 'string' ? item.error : undefined,
      }));
    this.consoleEntries = list(source.console)
      .slice(0, this.config.maxConsoleEntries)
      .map((item) => ({
        id: str(item.id, nextId()),
        level: CONSOLE_METHODS.includes(item.level as ConsoleMethod)
          ? (item.level as ConsoleMethod)
          : 'log',
        message: truncate(str(item.message)),
        timestamp: num(item.timestamp) ?? Date.now(),
      }));
    this.errors = list(source.errors)
      .slice(0, this.config.maxErrorEntries)
      .map((item) => ({
        id: str(item.id, nextId()),
        type: item.type === 'Promise Rejection' ? 'Promise Rejection' : 'JavaScript Error',
        message: truncate(str(item.message)),
        timestamp: num(item.timestamp) ?? Date.now(),
        stack: typeof item.stack === 'string' ? truncate(item.stack) : undefined,
      }));
    this.metrics = list(source.metrics)
      .slice(0, MAX_METRIC_ENTRIES)
      .map((item) => ({
        id: str(item.id, nextId()),
        name: str(item.name),
        data: item.data,
        duration: num(item.duration),
        timestamp: num(item.timestamp) ?? Date.now(),
      }));
    this.selectedRequestId = null;
    this.scheduleRender();
  }

  /**
   * Removes the UI, restores every patched API, detaches listeners, stops the
   * frame loop and uninstalls plugins. Safe to call more than once.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    for (const patch of this.patches.reverse()) {
      // Only restored when nobody has wrapped our replacement since; otherwise the
      // replacement stays in place but passes straight through (destroyed flag).
      restorePatch(patch.target, patch.key, patch.replacement, patch.original);
    }
    this.patches = [];
    for (const cleanup of this.cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // Listener removal cannot meaningfully fail; ignore.
      }
    }
    this.stopPerformanceLoop();
    this.widget?.remove();
    this.panel?.remove();
    this.widget = null;
    this.panel = null;

    for (const plugin of this.pluginSystem.getAll()) {
      this.pluginSystem
        .unregister(plugin.name)
        .catch((error) =>
          this.reportInternal(`Failed to uninstall plugin "${plugin.name}"`, error)
        );
    }

    this.emitSafely('inspector:destroy', undefined);
    this.events.removeAllListeners();
    this.network = [];
    this.consoleEntries = [];
    this.errors = [];
    this.metrics = [];
    this.marks.clear();
    EnhancedDevInspector.instances = EnhancedDevInspector.instances.filter(
      (instance) => instance !== this
    );
  }

  // ---------------------------------------------------------------------------
  // Capture
  // ---------------------------------------------------------------------------

  private get capturingAllowed(): boolean {
    return !this.destroyed && this.isRecording && !this.capturing;
  }

  /** Runs capture code with re-entrancy protection; capture failures never reach the page. */
  private capture(fn: () => void): void {
    if (!this.capturingAllowed) return;
    this.capturing = true;
    try {
      fn();
    } catch (error) {
      this.reportInternal('Capture failed', error);
    } finally {
      this.capturing = false;
    }
  }

  private emitSafely<K extends keyof DevInspectorEvents & string>(
    event: K,
    data: DevInspectorEvents[K]
  ): void {
    (this.events.emit as (event: string, data: unknown) => boolean)(event, data);
  }

  private pushBounded<T>(list: T[], entry: T, max: number): void {
    list.unshift(entry);
    if (list.length > max) list.length = max;
  }

  private patch(target: object, key: string, replacement: unknown): void {
    const original = (target as Record<string, unknown>)[key];
    (target as Record<string, unknown>)[key] = replacement;
    this.patches.push({ target, key, original, replacement });
  }

  private listen(target: EventTarget, type: string, handler: (event: any) => void): void {
    target.addEventListener(type, handler);
    this.cleanups.push(() => target.removeEventListener(type, handler));
  }

  private addNetworkEntry(entry: InspectorNetworkEntry): void {
    this.pushBounded(this.network, entry, this.config.maxNetworkEntries);
    this.emitSafely('network:request', { ...entry });
    this.scheduleRender();
  }

  private finishNetworkEntry(
    entry: InspectorNetworkEntry,
    status: number | 'error',
    duration: number,
    error?: string
  ): void {
    entry.status = status;
    entry.duration = Math.round(duration);
    if (error !== undefined) entry.error = error;
    this.emitSafely(status === 'error' ? 'network:error' : 'network:response', { ...entry });
    if (duration > this.config.slowRequestThreshold) {
      const issue: PerformanceIssue = {
        type: 'slow-network',
        message: `Slow network request: ${entry.url}`,
        url: entry.url,
        duration: entry.duration,
      };
      this.emitSafely('performance:issue', issue);
      this.callUser(this.config.onPerformanceIssue, issue);
    }
    this.scheduleRender();
  }

  private interceptFetch(): void {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called through Reflect.apply with the caller's receiver
    const originalFetch = typeof window.fetch === 'function' ? window.fetch : null;
    if (!originalFetch) return;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    const instrumentedFetch = function (
      this: unknown,
      ...args: Parameters<typeof fetch>
    ): Promise<Response> {
      let entry: InspectorNetworkEntry | null = null;
      const start = performance.now();
      self.capture(() => {
        entry = {
          id: nextId(),
          type: 'fetch',
          url: requestUrl(args[0]),
          method: requestMethod(args[0], args[1]),
          status: 'pending',
          timestamp: Date.now(),
        };
        self.addNetworkEntry(entry);
      });
      if (!entry) return Reflect.apply(originalFetch, this, args);
      const tracked = entry as InspectorNetworkEntry;
      let result: Promise<Response>;
      try {
        // Call through with the caller's receiver and arguments untouched.
        result = Reflect.apply(originalFetch, this, args);
      } catch (error) {
        self.capture(() =>
          self.finishNetworkEntry(
            tracked,
            'error',
            performance.now() - start,
            error instanceof Error ? error.message : String(error)
          )
        );
        throw error;
      }
      return Promise.resolve(result).then(
        (response) => {
          self.capture(() =>
            self.finishNetworkEntry(tracked, response.status, performance.now() - start)
          );
          return response;
        },
        (error: unknown) => {
          self.capture(() =>
            self.finishNetworkEntry(
              tracked,
              'error',
              performance.now() - start,
              error instanceof Error ? error.message : String(error)
            )
          );
          throw error;
        }
      );
    };
    this.patch(window, 'fetch', instrumentedFetch);
  }

  private interceptXHR(): void {
    const XHR = typeof XMLHttpRequest === 'function' ? XMLHttpRequest : null;
    if (!XHR) return;
    const proto = XHR.prototype;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-applied to each request through Reflect.apply
    const originalOpen = proto.open as AnyFunction;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- re-applied to each request through Reflect.apply
    const originalSend = proto.send as AnyFunction;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    // Patch the prototype rather than replacing the constructor, so
    // `instanceof XMLHttpRequest` and constants such as XMLHttpRequest.DONE keep working.
    const open = function (this: XMLHttpRequest, ...args: unknown[]) {
      const result = Reflect.apply(originalOpen, this, args) as unknown;
      if (!self.destroyed) {
        // open() on a request in flight terminates it without abort/loadend events.
        self.xhrState.get(this)?.terminate?.();
        self.xhrState.set(this, {
          method: typeof args[0] === 'string' ? args[0].toUpperCase() : 'GET',
          url: requestUrl(args[1]),
        });
      }
      return result;
    };

    const send = function (this: XMLHttpRequest, ...args: unknown[]) {
      const state = self.xhrState.get(this);
      const tracking: { fail?: (error: unknown) => void } = {};
      if (state) self.capture(() => (tracking.fail = self.trackXhr(this, state)));
      try {
        return Reflect.apply(originalSend, this, args) as unknown;
      } catch (error) {
        // send() threw (e.g. InvalidStateError on a second send(), or a synchronous
        // NetworkError): no request was started by this call.
        tracking.fail?.(error);
        throw error;
      }
    };

    this.patch(proto, 'open', open);
    this.patch(proto, 'send', send);
  }

  private trackXhr(xhr: XMLHttpRequest, state: XhrState): (error: unknown) => void {
    const previous = {
      entry: state.entry,
      start: state.start,
      failure: state.failure,
      terminate: state.terminate,
    };
    let settled = false;
    const entry: InspectorNetworkEntry = {
      id: nextId(),
      type: 'xhr',
      url: state.url,
      method: state.method,
      status: 'pending',
      timestamp: Date.now(),
    };
    const startedAt = performance.now();
    state.entry = entry;
    state.start = startedAt;
    state.failure = undefined;
    const fail = (reason: string) => () => {
      state.failure = reason;
    };
    const onError = fail('Network error');
    const onAbort = fail('Request aborted');
    const onTimeout = fail('Request timed out');
    const detach = () => {
      xhr.removeEventListener('error', onError);
      xhr.removeEventListener('abort', onAbort);
      xhr.removeEventListener('timeout', onTimeout);
      xhr.removeEventListener('loadend', onLoadEnd);
    };
    const onLoadEnd = () => {
      detach();
      if (settled || state.entry !== entry || this.destroyed) return;
      settled = true;
      const duration = performance.now() - (state.start ?? performance.now());
      const failed = state.failure !== undefined || xhr.status === 0;
      this.capture(() =>
        this.finishNetworkEntry(
          entry,
          failed ? 'error' : xhr.status,
          duration,
          failed ? (state.failure ?? 'Network error') : undefined
        )
      );
    };
    xhr.addEventListener('error', onError);
    xhr.addEventListener('abort', onAbort);
    xhr.addEventListener('timeout', onTimeout);
    xhr.addEventListener('loadend', onLoadEnd);
    state.terminate = () => {
      detach();
      if (settled || this.destroyed) return;
      settled = true;
      this.capture(() =>
        this.finishNetworkEntry(entry, 'error', performance.now() - startedAt, 'Request aborted')
      );
    };
    this.addNetworkEntry(entry);
    // Called when send() throws: the request already in flight (if any) keeps its
    // own entry, and this attempt is recorded as failed.
    return (error: unknown) => {
      detach();
      if (settled) return;
      settled = true;
      if (state.entry === entry) Object.assign(state, previous);
      if (this.destroyed) return;
      this.capture(() =>
        this.finishNetworkEntry(
          entry,
          'error',
          performance.now() - startedAt,
          error instanceof Error ? error.message : String(error)
        )
      );
    };
  }

  private interceptConsole(): void {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    for (const level of CONSOLE_METHODS) {
      const original = (console as unknown as Record<string, unknown>)[level];
      if (typeof original !== 'function') continue;
      const wrapper = function (this: unknown, ...args: unknown[]) {
        // The real console runs first and its result (and any exception) is passed through.
        const result = Reflect.apply(
          original as AnyFunction,
          this === undefined ? console : this,
          args
        ) as unknown;
        self.capture(() => {
          const entry: InspectorConsoleEntry = {
            id: nextId(),
            level,
            message: truncate(args.map(stringifyArg).join(' ')),
            timestamp: Date.now(),
          };
          self.pushBounded(self.consoleEntries, entry, self.config.maxConsoleEntries);
          self.emitSafely('console:log', { ...entry });
          self.scheduleRender();
        });
        return result;
      };
      this.patch(console, level, wrapper);
    }
  }

  private interceptErrors(): void {
    const record = (entry: InspectorErrorEntry, error: Error) => {
      this.pushBounded(this.errors, entry, this.config.maxErrorEntries);
      this.emitSafely('error:uncaught', { ...entry });
      this.callUser(this.config.onError, error);
      this.scheduleRender();
    };

    this.listen(window, 'error', (event: ErrorEvent) => {
      this.capture(() => {
        const error =
          event.error instanceof Error
            ? event.error
            : new Error(String(event.message ?? 'Unknown error'));
        record(
          {
            id: nextId(),
            type: 'JavaScript Error',
            message: truncate(String(event.message || error.message)),
            timestamp: Date.now(),
            stack:
              this.config.captureStackTraces && error.stack ? truncate(error.stack) : undefined,
            filename:
              typeof event.filename === 'string' && event.filename ? event.filename : undefined,
            lineno: typeof event.lineno === 'number' ? event.lineno : undefined,
            colno: typeof event.colno === 'number' ? event.colno : undefined,
          },
          error
        );
      });
    });

    this.listen(window, 'unhandledrejection', (event: PromiseRejectionEvent) => {
      this.capture(() => {
        const reason: unknown = event.reason;
        const error = reason instanceof Error ? reason : new Error(stringifyArg(reason));
        record(
          {
            id: nextId(),
            type: 'Promise Rejection',
            message: truncate(error.message),
            timestamp: Date.now(),
            stack:
              this.config.captureStackTraces && reason instanceof Error && reason.stack
                ? truncate(reason.stack)
                : undefined,
          },
          error
        );
      });
    });
  }

  private setupHotkeys(): void {
    const { toggle, minimize } = this.config.hotkeys;
    if (!toggle && !minimize) return;
    this.listen(document, 'keydown', (event: KeyboardEvent) => {
      const combo = eventCombo(event);
      if (toggle && combo === toggle) {
        event.preventDefault();
        this.toggle();
      } else if (minimize && combo === minimize) {
        event.preventDefault();
        if (!this.isVisible) this.show();
        this.minimize();
      }
    });
  }

  /**
   * Calls a user callback; a throwing callback (or the rejection of a promise it returns) is
   * reported but never breaks capture.
   */
  private callUser<T>(callback: ((value: T) => void) | undefined, value: T): void {
    if (!callback) return;
    try {
      const result: unknown = callback(value);
      if (isPromiseLike(result)) {
        result.then(undefined, (error: unknown) =>
          this.reportInternal('A DevInspector callback threw', error)
        );
      }
    } catch (error) {
      this.reportInternal('A DevInspector callback threw', error);
    }
  }

  private reportInternal(message: string, error: unknown): void {
    // Use the unpatched console so internal problems are visible but never captured.
    const patched = this.patches.find((patch) => patch.target === console && patch.key === 'error');
    const log = (patched ? patched.original : console.error) as AnyFunction;
    try {
      log.call(console, `[DevInspector] ${message}:`, error);
    } catch {
      // Nothing else we can do.
    }
  }

  // ---------------------------------------------------------------------------
  // Performance loop (runs only while the panel is visible)
  // ---------------------------------------------------------------------------

  private startPerformanceLoop(): void {
    if (
      !this.config.features.performance ||
      this.rafId !== null ||
      typeof requestAnimationFrame !== 'function'
    )
      return;
    let last = performance.now();
    let frames = 0;
    const tick = () => {
      if (this.destroyed || !this.isVisible) {
        this.rafId = null;
        return;
      }
      frames++;
      const now = performance.now();
      if (now - last >= 1000) {
        this.performanceStats.fps = Math.round((frames * 1000) / (now - last));
        frames = 0;
        last = now;
        const memory = (
          performance as unknown as {
            memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
          }
        ).memory;
        if (memory) {
          this.performanceStats.memory = {
            used: Math.round(memory.usedJSHeapSize / 1048576),
            total: Math.round(memory.totalJSHeapSize / 1048576),
            limit: Math.round(memory.jsHeapSizeLimit / 1048576),
          };
        }
        if (this.activeTab === 'performance') this.scheduleRender();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopPerformanceLoop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------

  private mountWhenReady(): void {
    if (document.body) {
      this.mount();
      return;
    }
    const onReady = () => {
      if (!this.destroyed && !this.widget) this.mount();
    };
    this.listen(document, 'DOMContentLoaded', onReady);
  }

  private get colors() {
    return PALETTES[this.config.theme];
  }

  private placement(offset: number): string {
    const [vertical, horizontal] = this.config.position.split('-');
    return `${vertical}: ${offset}px; ${horizontal}: ${offset}px;`;
  }

  private mount(): void {
    const widget = document.createElement('div');
    widget.className = 'devinspector-widget';
    widget.setAttribute('role', 'button');
    widget.setAttribute('aria-label', 'Open DevInspector');
    widget.title = 'DevInspector';
    widget.textContent = '🔍';
    widget.style.cssText = `position: fixed; ${this.placement(24)} width: 56px; height: 56px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 50%;
      display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 999999;
      color: white; font-size: 24px; box-shadow: 0 8px 32px rgba(102, 126, 234, 0.4); user-select: none;`;
    widget.addEventListener('click', () => this.toggle());

    const panel = document.createElement('div');
    panel.className = 'devinspector-panel';
    panel.style.cssText = `position: fixed; ${this.placement(24)} width: 480px; max-width: calc(100vw - 48px);
      height: 650px; max-height: calc(100vh - 48px); background: ${this.colors.bg}; border: 1px solid ${this.colors.border};
      border-radius: 12px; display: none; flex-direction: column; z-index: 999998; box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px;
      color: ${this.colors.text}; overflow: hidden;`;
    // One delegated listener survives every re-render (no per-render listener churn).
    panel.addEventListener('click', (event) => this.handlePanelClick(event));

    this.widget = widget;
    this.panel = panel;
    document.body.appendChild(widget);
    document.body.appendChild(panel);
    this.render();
  }

  private handlePanelClick(event: Event): void {
    const target = event.target as Element | null;
    const actionable = target?.closest?.('[data-action]');
    if (!actionable) return;
    const action = actionable.getAttribute('data-action');
    switch (action) {
      case 'minimize':
        this.minimize();
        break;
      case 'close':
        this.hide();
        break;
      case 'tab': {
        const tab = actionable.getAttribute('data-tab') as TabId;
        if (['network', 'console', 'performance', 'errors'].includes(tab)) {
          this.activeTab = tab;
          this.render();
        }
        break;
      }
      case 'clear':
        this.clear(
          (actionable.getAttribute('data-target') as
            'network' | 'console' | 'errors' | 'metrics') ?? 'all'
        );
        break;
      case 'toggle-recording':
        this.toggleRecording();
        break;
      case 'select-request':
        this.selectedRequestId = actionable.getAttribute('data-id');
        this.render();
        break;
      case 'close-details':
        this.selectedRequestId = null;
        this.render();
        break;
    }
  }

  /** Coalesces renders triggered by bursts of captured events into one microtask. */
  private scheduleRender(): void {
    if (this.renderQueued || !this.panel || !this.isVisible) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      if (!this.destroyed) this.render();
    });
  }

  private render(): void {
    if (!this.panel || !this.isVisible) return;
    const c = this.colors;
    const button = (action: string, label: string, extra = '', background = '#374151') =>
      `<button type="button" data-action="${action}" ${extra} style="padding: 6px 12px; background: ${background}; border: none; color: white; cursor: pointer; border-radius: 6px; margin-right: 8px;">${label}</button>`;
    const tabs: { id: TabId; label: string; count?: number }[] = [
      { id: 'network', label: 'Network', count: this.network.length },
      { id: 'console', label: 'Console', count: this.consoleEntries.length },
      { id: 'performance', label: 'Performance' },
      { id: 'errors', label: 'Errors', count: this.errors.length },
    ];

    const header = `
      <div style="display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; background: ${c.header}; border-bottom: 1px solid ${c.border};">
        <div style="display: flex; align-items: center; gap: 8px;">
          <span style="width: 8px; height: 8px; border-radius: 50%; background: ${this.isRecording ? '#ef4444' : '#6b7280'};"></span>
          <span style="font-weight: 600; font-size: 14px;">DevInspector v${escapeHtml(VERSION)}</span>
        </div>
        <div style="display: flex; gap: 4px;">
          <button type="button" data-action="minimize" aria-label="Minimize" style="padding: 6px; background: none; border: none; color: ${c.muted}; cursor: pointer;">−</button>
          <button type="button" data-action="close" aria-label="Close" style="padding: 6px; background: none; border: none; color: ${c.muted}; cursor: pointer;">×</button>
        </div>
      </div>`;

    if (this.isMinimized) {
      this.panel.innerHTML = header;
      return;
    }

    const tabBar = tabs
      .map(
        (
          tab
        ) => `<button type="button" data-action="tab" data-tab="${tab.id}" style="padding: 12px 16px; border: none; cursor: pointer;
          background: ${this.activeTab === tab.id ? c.bg : 'transparent'}; color: ${this.activeTab === tab.id ? '#3b82f6' : c.muted};
          border-bottom: 2px solid ${this.activeTab === tab.id ? '#3b82f6' : 'transparent'};">${tab.label}${
            tab.count !== undefined
              ? ` <span style="background: #374151; color: white; padding: 2px 6px; border-radius: 10px; font-size: 11px; margin-left: 4px;">${tab.count}</span>`
              : ''
          }</button>`
      )
      .join('');

    let content = '';
    switch (this.activeTab) {
      case 'network':
        content = this.renderNetwork(button);
        break;
      case 'console':
        content = this.renderConsole(button);
        break;
      case 'performance':
        content = this.renderPerformance(button);
        break;
      case 'errors':
        content = this.renderErrors(button);
        break;
    }

    this.panel.innerHTML = `${header}
      <div style="display: flex; background: ${c.header}; border-bottom: 1px solid ${c.border};">${tabBar}</div>
      <div style="flex: 1; min-height: 0; display: flex; flex-direction: column;">${content}</div>`;
  }

  private toolbar(buttons: string, summary: string): string {
    const c = this.colors;
    return `<div style="padding: 12px; border-bottom: 1px solid ${c.border}; background: ${c.toolbar}; display: flex; align-items: center;">
      ${buttons}<span style="margin-left: auto; color: ${c.muted}; font-size: 12px;">${summary}</span></div>`;
  }

  private empty(text: string): string {
    return `<div style="display: flex; align-items: center; justify-content: center; height: 200px; color: ${this.colors.muted};">${text}</div>`;
  }

  private renderNetwork(
    button: (action: string, label: string, extra?: string, background?: string) => string
  ): string {
    const c = this.colors;
    const visible = this.config.hideAssets
      ? this.network.filter((entry) => !ASSET_PATTERN.test(entry.url))
      : this.network;
    const rows = visible
      .map((entry) => {
        const selected = entry.id === this.selectedRequestId;
        return `<div data-action="select-request" data-id="${escapeHtml(entry.id)}" style="padding: 10px 16px; border-bottom: 1px solid ${c.row}; cursor: pointer; ${selected ? 'background: rgba(59, 130, 246, 0.25);' : ''}">
          <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
            <div style="display: flex; gap: 8px;">
              <span style="background: ${methodColor(entry.method)}; color: white; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600;">${escapeHtml(entry.method)}</span>
              <span style="color: ${statusColor(entry.status)}; font-weight: 600;">${escapeHtml(entry.status)}</span>
              <span style="color: ${c.muted};">${entry.duration ?? '-'}ms</span>
            </div>
            <span style="color: ${c.muted}; font-size: 11px;">${escapeHtml(new Date(entry.timestamp).toLocaleTimeString())}</span>
          </div>
          <div style="font-size: 12px; word-break: break-all;">${escapeHtml(entry.url)}</div>
        </div>`;
      })
      .join('');
    const selected = this.selectedRequestId
      ? this.network.find((entry) => entry.id === this.selectedRequestId)
      : undefined;
    const details = selected
      ? `<div style="border-top: 1px solid ${c.border}; max-height: 200px; overflow-y: auto; background: ${c.toolbar}; padding: 12px 16px; font-size: 12px;">
          <div style="display: flex; justify-content: space-between; margin-bottom: 8px;"><strong>Request details</strong>
            <button type="button" data-action="close-details" aria-label="Close details" style="background: none; border: none; color: ${c.muted}; cursor: pointer;">×</button></div>
          <div><strong>URL:</strong> ${escapeHtml(selected.url)}</div>
          <div><strong>Method:</strong> ${escapeHtml(selected.method)}</div>
          <div><strong>Type:</strong> ${escapeHtml(selected.type)}</div>
          <div><strong>Status:</strong> ${escapeHtml(selected.status)}</div>
          <div><strong>Duration:</strong> ${selected.duration ?? '-'}ms</div>
          ${selected.error ? `<div><strong>Error:</strong> ${escapeHtml(selected.error)}</div>` : ''}
        </div>`
      : '';
    return `${this.toolbar(
      button('clear', 'Clear', 'data-target="network"') +
        button(
          'toggle-recording',
          this.isRecording ? 'Pause' : 'Resume',
          '',
          this.isRecording ? '#ef4444' : '#22c55e'
        ),
      `${visible.length} requests`
    )}
      <div style="flex: 1; overflow-y: auto;">${rows || this.empty('No network activity')}</div>${details}`;
  }

  private renderConsole(button: (action: string, label: string, extra?: string) => string): string {
    const c = this.colors;
    const rows = this.consoleEntries
      .map(
        (
          entry
        ) => `<div style="padding: 8px 16px; border-bottom: 1px solid ${c.row}; font-size: 12px;">
          <span style="color: ${levelColor(entry.level)}; text-transform: uppercase; font-weight: 600;">[${escapeHtml(entry.level)}]</span>
          <span style="color: ${c.muted}; margin: 0 8px;">${escapeHtml(new Date(entry.timestamp).toLocaleTimeString())}</span>
          <span style="white-space: pre-wrap; word-break: break-word;">${escapeHtml(entry.message)}</span>
        </div>`
      )
      .join('');
    return `${this.toolbar(button('clear', 'Clear', 'data-target="console"'), `${this.consoleEntries.length} logs`)}
      <div style="flex: 1; overflow-y: auto; font-family: monospace;">${rows || this.empty('No console logs')}</div>`;
  }

  private renderPerformance(
    button: (action: string, label: string, extra?: string) => string
  ): string {
    const c = this.colors;
    const { fps, memory } = this.performanceStats;
    const rows = this.metrics
      .slice(0, 100)
      .map(
        (
          metric
        ) => `<div style="padding: 6px 0; border-bottom: 1px solid ${c.row}; font-size: 12px;">
          <strong>${escapeHtml(metric.name)}</strong>
          ${metric.duration !== undefined ? `<span style="color: ${c.muted};"> ${metric.duration.toFixed(1)}ms</span>` : ''}
          ${metric.data !== undefined ? `<span style="color: ${c.muted};"> ${escapeHtml(truncate(stringifyArg(metric.data)))}</span>` : ''}
        </div>`
      )
      .join('');
    return `${this.toolbar(button('clear', 'Clear', 'data-target="metrics"'), `${this.metrics.length} metrics`)}
      <div style="flex: 1; overflow-y: auto; padding: 16px;">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 16px;">
          <div style="background: #1e3a8a; border-radius: 12px; padding: 16px; text-align: center;">
            <div style="font-size: 28px; font-weight: 700; color: #93c5fd;">${this.config.features.performance ? fps : '-'}</div>
            <div style="font-size: 12px; color: #bfdbfe;">FPS</div>
          </div>
          <div style="background: #166534; border-radius: 12px; padding: 16px; text-align: center;">
            <div style="font-size: 28px; font-weight: 700; color: #86efac;">${memory ? `${memory.used} MB` : 'N/A'}</div>
            <div style="font-size: 12px; color: #bbf7d0;">Memory</div>
          </div>
        </div>
        ${rows || `<div style="color: ${c.muted};">Use track(), markStart() and markEnd() to record metrics.</div>`}
      </div>`;
  }

  private renderErrors(button: (action: string, label: string, extra?: string) => string): string {
    const c = this.colors;
    const rows = this.errors
      .map(
        (error) => `<div style="padding: 12px 16px; border-bottom: 1px solid ${c.row};">
          <div style="display: flex; justify-content: space-between; margin-bottom: 6px;">
            <span style="color: #ef4444; font-weight: 600;">${escapeHtml(error.type)}</span>
            <span style="color: ${c.muted}; font-size: 11px;">${escapeHtml(new Date(error.timestamp).toLocaleTimeString())}</span>
          </div>
          <div style="color: #f87171; margin-bottom: 6px; word-break: break-word;">${escapeHtml(error.message)}</div>
          ${error.stack ? `<pre style="background: ${c.code}; padding: 8px; border-radius: 4px; font-size: 11px; color: ${c.muted}; overflow-x: auto; white-space: pre-wrap;">${escapeHtml(error.stack)}</pre>` : ''}
        </div>`
      )
      .join('');
    return `${this.toolbar(button('clear', 'Clear', 'data-target="errors"'), `${this.errors.length} errors`)}
      <div style="flex: 1; overflow-y: auto;">${rows || this.empty('No errors recorded')}</div>`;
  }
}

function statusColor(status: InspectorNetworkEntry['status']): string {
  if (typeof status !== 'number') return '#6b7280';
  if (status >= 200 && status < 300) return '#22c55e';
  if (status >= 300 && status < 400) return '#f59e0b';
  if (status >= 400) return '#ef4444';
  return '#6b7280';
}

function methodColor(method: string): string {
  switch (method) {
    case 'GET':
      return '#16a34a';
    case 'POST':
      return '#2563eb';
    case 'PUT':
      return '#d97706';
    case 'DELETE':
      return '#dc2626';
    case 'PATCH':
      return '#7c3aed';
    default:
      return '#6b7280';
  }
}

function levelColor(level: ConsoleMethod): string {
  switch (level) {
    case 'info':
      return '#60a5fa';
    case 'warn':
      return '#fbbf24';
    case 'error':
      return '#f87171';
    case 'debug':
      return '#a78bfa';
    default:
      return 'inherit';
  }
}

export default EnhancedDevInspector;
