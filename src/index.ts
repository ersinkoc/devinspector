/**
 * DevInspector - developer debugging panel for web applications.
 */

// Default inspector
export { EnhancedDevInspector as DevInspector } from './enhanced-simple';
export { EnhancedDevInspector } from './enhanced-simple';
export type {
  DevInspectorEvents,
  InspectorConsoleEntry,
  InspectorErrorEntry,
  InspectorExport,
  InspectorMetricEntry,
  InspectorNetworkEntry,
} from './enhanced-simple';
export type {
  DevInspectorConfig,
  InspectorPosition,
  InspectorTheme,
  PerformanceIssue,
} from './core/config';
export { VERSION } from './version';

// Building blocks
export { EventEmitter } from './core/event-emitter';
export type { Plugin, PluginContext } from './core/plugin-system';
export { BasePlugin } from './core/plugin-system';
export { CircularStorage, IndexedStorage } from './core/storage';

// Legacy inspectors (deprecated)
export { DevInspector as OriginalDevInspector } from './core/inspector';
export { SimpleDevInspector } from './simple-inspector';
export type {
  NetworkRequest,
  NetworkResponse,
  NetworkError,
} from './monitors/network/fetch-interceptor';
export type { ConsoleEntry, ConsoleLevel } from './monitors/console/console-interceptor';
export type { WebSocketConnection, WebSocketMessage } from './monitors/network/websocket-monitor';

import { EnhancedDevInspector } from './enhanced-simple';
export default EnhancedDevInspector;
