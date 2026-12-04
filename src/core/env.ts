/**
 * Helpers shared by every inspector variant.
 */

/**
 * Reads `process.env.NODE_ENV` without assuming `process` exists.
 *
 * The expression is written out literally so bundlers (webpack DefinePlugin,
 * Vite, esbuild `define`, Rollup replace) substitute it at build time. In a
 * browser without such substitution, `process` is undefined and the access
 * throws, which is caught here.
 */
export function readNodeEnv(): string | undefined {
  try {
    return process.env.NODE_ENV;
  } catch {
    return undefined;
  }
}

/** Default for the `enabled` option: on everywhere except production builds. */
export function defaultEnabled(): boolean {
  return readNodeEnv() !== 'production';
}

/**
 * A size limit from user config: non-negative finite numbers are floored (0 keeps
 * nothing); anything else falls back to the default.
 */
export function normalizeLimit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

/** True when a DOM is available (browser, jsdom), false during SSR/Node. */
export function hasDom(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/** Escapes a value for use in HTML text or a quoted attribute. */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPES[ch] as string);
}

/**
 * A copy of `options` without its `undefined` values, so that spreading it over
 * defaults keeps a default when an option is passed as `undefined` (forwarded unset).
 */
export function definedOnly<T extends object>(options: T | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(options ?? {}).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}

/** Whether a callback returned a promise (an `async` function passes a `=> void` type). */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
