import type { Plugin } from './plugin-system';

export type InspectorPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type InspectorTheme = 'dark' | 'light' | 'auto';

/** A performance problem reported through `onPerformanceIssue`. */
export interface PerformanceIssue {
  /** `'slow-network'` from the default inspector; the legacy inspector also reports e.g. `'low-fps'`, `'long-task'`. */
  type: string;
  message?: string;
  url?: string;
  duration?: number;
  [detail: string]: unknown;
}

/** Options accepted by `DevInspector` (and by the legacy `OriginalDevInspector`). */
export interface DevInspectorConfig {
  /**
   * Turn the inspector on or off. When off, nothing is patched and no UI is
   * created. Defaults to `process.env.NODE_ENV !== 'production'`.
   */
  enabled?: boolean;
  position?: InspectorPosition;
  theme?: InspectorTheme;
  /** Key combinations such as `'ctrl+shift+d'`; an empty string disables one. */
  hotkeys?: {
    toggle?: string;
    minimize?: string;
  };
  features?: {
    network?: boolean;
    console?: boolean;
    performance?: boolean;
    errors?: boolean;
    /** Not implemented yet; accepted for forward compatibility. */
    state?: boolean;
    /** Not implemented yet; accepted for forward compatibility. */
    dom?: boolean;
    /** Not implemented yet; accepted for forward compatibility. */
    storage?: boolean;
  };
  plugins?: Plugin[];
  /** Maximum network entries kept in memory (default 1000). */
  maxNetworkEntries?: number;
  /** Maximum console entries kept in memory (default 500). */
  maxConsoleEntries?: number;
  /** Maximum error entries kept in memory (default 100). */
  maxErrorEntries?: number;
  captureStackTraces?: boolean;
  networkFilters?: {
    /** Hide requests for static assets (scripts, styles, images, fonts) in the list. */
    hideAssets?: boolean;
    /** Accepted but not implemented by the default inspector. */
    hideCached?: boolean;
  };
  /** Requests slower than this many milliseconds are reported as performance issues (default 3000). */
  slowRequestThreshold?: number;
  /** Called with errors captured from the page (uncaught errors and unhandled rejections). */
  onError?: (error: Error) => void;
  onPerformanceIssue?: (issue: PerformanceIssue) => void;
  /** Legacy option, unused. */
  workerUrl?: string;
  /** Legacy option, unused. */
  remoteConfig?: unknown;
}
