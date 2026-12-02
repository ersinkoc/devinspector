import { oxogConfig } from './eslint.base.mjs';

export default [
  // Browser globals: the inspector UI and monitors use window, document and DOM APIs.
  ...oxogConfig({ browser: true }),
  {
    // Repo policy since 1.x: the public plugin and event API (PluginContext,
    // DevInspectorEvents, BasePlugin, the legacy inspector methods) is typed `any`;
    // narrowing it to `unknown` would break consumer code.
    files: ['src/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // The deprecated 1.x inspector tree (OriginalDevInspector, SimpleDevInspector and
    // their monitors and UI) passes console arguments, XHR/fetch/WebSocket objects and
    // storage entries around as `any`. It is kept for compatibility, not developed
    // further; the default inspector (src/enhanced-simple.ts and src/core) is fully checked.
    files: [
      'src/core/inspector.ts',
      'src/core/utils.ts',
      'src/simple-inspector.ts',
      'src/monitors/**/*.ts',
      'src/ui/**/*.ts',
    ],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  {
    // The network interceptors keep the original fetch, XHR and sendBeacon methods to
    // call them with the right receiver and to restore them on uninstall.
    files: ['src/monitors/network/*.ts'],
    rules: { '@typescript-eslint/unbound-method': 'off' },
  },
];
