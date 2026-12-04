import { EventEmitter } from './event-emitter';
import { CircularStorage, IndexedStorage } from './storage';
import { PluginSystem } from './plugin-system';
import type { DevInspectorConfig } from './config';
import { defaultEnabled, definedOnly, hasDom, normalizeLimit } from './env';

export type { DevInspectorConfig };

export interface InspectorEvents {
  'inspector:ready': void;
  'inspector:show': void;
  'inspector:hide': void;
  'inspector:minimize': void;
  'inspector:destroy': void;
  'network:request': any;
  'network:response': any;
  'network:error': any;
  'network:progress': any;
  'network:websocket:connection': any;
  'network:websocket:message': any;
  'network:websocket:status': any;
  'network:websocket:error': any;
  'network:evict': any;
  'console:log': any;
  'console:clear': void;
  'console:execute': string;
  'console:evict': any;
  'performance:metric': any;
  'performance:data': any;
  'performance:metrics': any;
  'performance:longtask': any;
  'performance:navigation': any;
  'performance:mark': any;
  'error:caught': any;
  'error:uncaught': any;
  'error:evict': any;
  'state:change': any;
  'dom:mutation': any;
  'storage:change': any;
  'plugin:registered': { name: string; version: string };
  'plugin:unregistered': { name: string };
  'plugin:enabled': { name: string };
  'plugin:disabled': { name: string };
}

/**
 * @deprecated The original, asynchronously initialised inspector. It is kept for
 * backwards compatibility; use the default export (`DevInspector`) instead.
 */
export class DevInspector {
  private static instance: DevInspector | null = null;
  private config!: Required<DevInspectorConfig>;
  private events!: EventEmitter<InspectorEvents>;
  private pluginSystem!: PluginSystem;
  private networkStorage!: CircularStorage<any>;
  private consoleStorage!: CircularStorage<any>;
  private performanceStorage!: IndexedStorage<any>;
  private errorStorage!: CircularStorage<any>;
  private isVisible: boolean = false;
  private isMinimized: boolean = false;
  private monitors: Map<string, any> = new Map();
  private ui: any = null;
  private initialized: boolean = false;
  private cleanupFunctions: (() => void)[] = [];
  private initPromise: Promise<void> | null = null;
  private destroyed: boolean = false;
  private uninstallingPlugins = new Set<string>();

  constructor(config: DevInspectorConfig = {}) {
    if (DevInspector.instance) {
      console.warn('DevInspector instance already exists. Returning existing instance.');
      return DevInspector.instance;
    }

    this.config = this.mergeConfig(config);
    this.events = new EventEmitter<InspectorEvents>({ maxListeners: 100 });

    this.networkStorage = new CircularStorage({
      maxSize: this.config.maxNetworkEntries,
      onEvict: (entry) => this.events.emit('network:evict', entry),
    });

    this.consoleStorage = new CircularStorage({
      maxSize: this.config.maxConsoleEntries,
      onEvict: (entry) => this.events.emit('console:evict', entry),
    });

    this.performanceStorage = new IndexedStorage({
      maxSize: 1000,
      ttl: 60 * 60 * 1000, // 1 hour
    });

    this.errorStorage = new CircularStorage({
      maxSize: this.config.maxErrorEntries,
      onEvict: (entry) => this.events.emit('error:evict', entry),
    });

    this.pluginSystem = new PluginSystem({
      inspector: this,
      storage: {
        network: this.networkStorage,
        console: this.consoleStorage,
        performance: this.performanceStorage,
        error: this.errorStorage,
      },
      events: this.events,
      config: this.config,
    });

    if (this.config.enabled) {
      void this.init();
    }

    DevInspector.instance = this;
  }

  private mergeConfig(config: DevInspectorConfig): Required<DevInspectorConfig> {
    const defaultConfig: Required<DevInspectorConfig> = {
      enabled: defaultEnabled(),
      position: 'bottom-right',
      theme: 'auto',
      hotkeys: {
        toggle: 'ctrl+shift+d',
        minimize: 'ctrl+shift+m',
      },
      features: {
        network: true,
        console: true,
        performance: true,
        errors: true,
        state: true,
        dom: true,
        storage: true,
      },
      plugins: [],
      maxNetworkEntries: 1000,
      maxConsoleEntries: 500,
      captureStackTraces: true,
      networkFilters: {
        hideAssets: false,
        hideCached: false,
      },
      onError: () => {},
      onPerformanceIssue: () => {},
      maxErrorEntries: 100,
      slowRequestThreshold: 3000,
      workerUrl: undefined as unknown as string,
      remoteConfig: null,
    };

    return {
      ...defaultConfig,
      ...definedOnly(config),
      hotkeys: { ...defaultConfig.hotkeys, ...definedOnly(config.hotkeys) },
      features: { ...defaultConfig.features, ...definedOnly(config.features) },
      networkFilters: { ...defaultConfig.networkFilters, ...definedOnly(config.networkFilters) },
      // Invalid limits (negative, NaN, Infinity) fall back to the defaults, as in DevInspector.
      maxNetworkEntries: normalizeLimit(config.maxNetworkEntries, defaultConfig.maxNetworkEntries),
      maxConsoleEntries: normalizeLimit(config.maxConsoleEntries, defaultConfig.maxConsoleEntries),
      maxErrorEntries: normalizeLimit(config.maxErrorEntries, defaultConfig.maxErrorEntries),
    };
  }

  private init(): Promise<void> {
    // Share one initialisation between the constructor and show(), so monitors
    // are never installed twice.
    if (!this.initPromise) this.initPromise = this.runInit();
    return this.initPromise;
  }

  private async runInit(): Promise<void> {
    if (this.initialized || this.destroyed || !hasDom()) return;

    try {
      await this.loadMonitors();
      if (this.destroyed) return this.teardown();
      await this.loadUI();
      if (this.destroyed) return this.teardown();
      await this.registerPlugins();
      if (this.destroyed) return this.teardown();
      this.setupHotkeys();

      this.initialized = true;
      this.events.emit('inspector:ready');
    } catch (error) {
      // Undo whatever was installed before the failure.
      this.teardown();
      this.initPromise = null;
      console.error('Failed to initialize DevInspector:', error);
      this.config.onError?.(error as Error);
    }
  }

  private async loadMonitors(): Promise<void> {
    const features = this.config.features;

    if (features.network) {
      const { NetworkMonitor } = await import('../monitors/network/network-monitor');
      const monitor = new NetworkMonitor(this);
      this.monitors.set('network', monitor);
      monitor.start();
    }

    if (features.console) {
      const { ConsoleMonitor } = await import('../monitors/console/console-monitor');
      const monitor = new ConsoleMonitor(this);
      this.monitors.set('console', monitor);
      monitor.start();
    }

    if (features.performance) {
      const { PerformanceMonitor } = await import('../monitors/performance/performance-monitor');
      const monitor = new PerformanceMonitor(this);
      this.monitors.set('performance', monitor);
      monitor.start();
    }

    if (features.errors) {
      const { ErrorMonitor } = await import('../monitors/error/error-monitor');
      const monitor = new ErrorMonitor(this);
      this.monitors.set('error', monitor);
      monitor.start();
    }

    if (features.state) {
      const { StateMonitor } = await import('../monitors/state/state-monitor');
      const monitor = new StateMonitor(this);
      this.monitors.set('state', monitor);
      monitor.start();
    }

    if (features.dom) {
      const { DOMMonitor } = await import('../monitors/dom/dom-monitor');
      const monitor = new DOMMonitor(this);
      this.monitors.set('dom', monitor);
      monitor.start();
    }

    if (features.storage) {
      const { StorageMonitor } = await import('../monitors/storage/storage-monitor');
      const monitor = new StorageMonitor(this);
      this.monitors.set('storage', monitor);
      monitor.start();
    }
  }

  private async loadUI(): Promise<void> {
    const { DevInspectorUI } = await import('../ui/inspector-ui');
    this.ui = new DevInspectorUI(this);
    await this.ui.init();
  }

  private async registerPlugins(): Promise<void> {
    for (const plugin of this.config.plugins) {
      try {
        await this.pluginSystem.register(plugin);
      } catch (error) {
        console.error(`Failed to register plugin:`, error);
      }
    }
  }

  private setupHotkeys(): void {
    const handleKeydown = (event: KeyboardEvent) => {
      const { hotkeys } = this.config;
      const combo = this.getKeyCombo(event);

      if (combo === hotkeys.toggle) {
        event.preventDefault();
        this.toggle();
      } else if (combo === hotkeys.minimize) {
        event.preventDefault();
        this.minimize();
      }
    };

    document.addEventListener('keydown', handleKeydown);
    this.cleanupFunctions.push(() => document.removeEventListener('keydown', handleKeydown));
  }

  private getKeyCombo(event: KeyboardEvent): string {
    const parts: string[] = [];
    if (event.ctrlKey) parts.push('ctrl');
    if (event.altKey) parts.push('alt');
    if (event.shiftKey) parts.push('shift');
    if (event.metaKey) parts.push('meta');
    parts.push(event.key.toLowerCase());
    return parts.join('+');
  }

  show(): void {
    if (this.destroyed) return;
    if (!this.initialized) {
      this.init()
        .then(() => {
          // Only retry show() once init has actually succeeded (no retry loop on failure).
          if (this.initialized && !this.destroyed) this.show();
        })
        .catch((err) => {
          console.error('Failed to show inspector:', err);
          this.config.onError?.(err);
        });
      return;
    }

    this.isVisible = true;
    this.isMinimized = false;
    this.ui?.show();
    this.events.emit('inspector:show');
  }

  hide(): void {
    this.isVisible = false;
    this.ui?.hide();
    this.events.emit('inspector:hide');
  }

  minimize(): void {
    this.isMinimized = true;
    this.ui?.minimize();
    this.events.emit('inspector:minimize');
  }

  toggle(): void {
    if (this.isVisible && !this.isMinimized) {
      this.hide();
    } else {
      this.show();
    }
  }

  private teardown(): void {
    this.monitors.forEach((monitor) => {
      try {
        monitor.stop?.();
      } catch (error) {
        console.error('DevInspector: failed to stop a monitor', error);
      }
    });
    this.monitors.clear();

    this.ui?.destroy();
    this.ui = null;

    this.cleanupFunctions.forEach((cleanup) => cleanup());
    this.cleanupFunctions = [];

    this.uninstallPlugins();
  }

  /** Disables and uninstalls every registered plugin; failures are reported, not thrown. */
  private uninstallPlugins(names = this.pluginSystem.getAll().map((plugin) => plugin.name)): void {
    for (const name of names) {
      // teardown() can run twice (destroy() during init); uninstall each plugin once.
      if (this.uninstallingPlugins.has(name)) continue;
      this.uninstallingPlugins.add(name);
      this.pluginSystem
        .unregister(name)
        .catch((error) => {
          console.error(`DevInspector: failed to uninstall plugin "${name}"`, error);
        })
        .finally(() => this.uninstallingPlugins.delete(name));
    }
  }

  destroy(): void {
    // A destroy() during the asynchronous init is honoured once init resumes.
    this.destroyed = true;
    this.teardown();

    this.events.emit('inspector:destroy');
    this.events.removeAllListeners();

    DevInspector.instance = null;
  }

  track(name: string, data: any): void {
    this.events.emit('performance:metric', {
      name,
      data,
      timestamp: Date.now(),
    });
  }

  markStart(name: string): void {
    performance.mark(`devinspector-${name}-start`);
  }

  markEnd(name: string): void {
    performance.mark(`devinspector-${name}-end`);
    try {
      performance.measure(
        `devinspector-${name}`,
        `devinspector-${name}-start`,
        `devinspector-${name}-end`
      );
    } catch (error) {
      console.warn(`Failed to measure ${name}:`, error);
    }
  }

  async use(plugin: any): Promise<void> {
    if (this.destroyed) throw new Error('DevInspector has been destroyed');
    await this.pluginSystem.register(plugin);
    if (this.destroyed) {
      // destroy() ran while install() was pending and could not see the plugin yet.
      this.uninstallPlugins([plugin.name]);
      throw new Error('DevInspector has been destroyed');
    }
  }

  export(): any {
    return {
      version: '1.0.0',
      timestamp: Date.now(),
      config: this.config,
      data: {
        network: this.networkStorage.getAll(),
        console: this.consoleStorage.getAll(),
        performance: this.performanceStorage.getAllValues(),
        errors: this.errorStorage.getAll(),
      },
    };
  }

  import(data: any): void {
    // Implementation for importing data
    console.log('Import functionality not yet implemented', data);
  }

  on<K extends keyof InspectorEvents>(
    event: K,
    listener: (data: InspectorEvents[K]) => void
  ): () => void {
    return this.events.on(event, listener);
  }

  off<K extends keyof InspectorEvents>(
    event: K,
    listener?: (data: InspectorEvents[K]) => void
  ): void {
    this.events.off(event, listener);
  }

  getEvents(): EventEmitter<InspectorEvents> {
    return this.events;
  }

  getStorage(type: 'network' | 'console' | 'performance' | 'error'): any {
    switch (type) {
      case 'network':
        return this.networkStorage;
      case 'console':
        return this.consoleStorage;
      case 'performance':
        return this.performanceStorage;
      case 'error':
        return this.errorStorage;
    }
  }

  getConfig(): Required<DevInspectorConfig> {
    return this.config;
  }

  getPluginSystem(): PluginSystem {
    return this.pluginSystem;
  }

  getMonitor(name: string): any {
    return this.monitors.get(name);
  }

  static getInstance(): DevInspector | null {
    return DevInspector.instance;
  }
}
