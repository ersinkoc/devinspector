/**
 * Restoring monkey patches when several wrappers are stacked on one API.
 *
 * A wrapper that cannot be removed (something else wrapped it since) stays in
 * place and passes straight through; it is remembered here with the value it
 * wraps, so whoever restores the wrapper on top of it skips over it. Destroying
 * inspectors or monitors in any order then still ends at the original API.
 */
const retired = new WeakMap<object, unknown>();

function unwrapRetired(value: unknown): unknown {
  let current = value;
  while (current !== null && typeof current === 'function' && retired.has(current))
    current = retired.get(current);
  return current;
}

/** Puts `original` back on `target[key]` if `replacement` is still installed there. */
export function restorePatch(
  target: object,
  key: string,
  replacement: unknown,
  original: unknown
): void {
  const record = target as Record<string, unknown>;
  if (record[key] === replacement) record[key] = unwrapRetired(original);
  else if (replacement !== null && typeof replacement === 'function')
    retired.set(replacement, original);
}
