/**
 * Real-browser checks that destroy() gives back the browser's own APIs
 * (identity, not just behaviour), whatever the order inspectors are destroyed in.
 * Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test } from 'vitest';
import DevInspector, { OriginalDevInspector } from '../../src/index';

type Destroyable = { destroy(): void };

const CONSOLE_METHODS = [
  'log',
  'info',
  'warn',
  'error',
  'debug',
  'trace',
  'table',
  'group',
  'groupCollapsed',
  'groupEnd',
  'clear',
  'count',
  'countReset',
  'time',
  'timeEnd',
  'timeLog',
  'assert',
  'dir',
  'dirxml',
  'profile',
  'profileEnd',
] as const;

/** Every API an inspector (default or legacy) patches, read from the live objects. */
function snapshot() {
  const proto = XMLHttpRequest.prototype;
  const consoleRecord = console as unknown as Record<string, unknown>;
  return {
    fetch: window.fetch,
    WebSocket: window.WebSocket,
    sendBeacon: navigator.sendBeacon,
    open: proto.open,
    send: proto.send,
    setRequestHeader: proto.setRequestHeader,
    ...Object.fromEntries(
      CONSOLE_METHODS.map((method) => [`console.${method}`, consoleRecord[method]])
    ),
  } as Record<string, unknown>;
}

const native = snapshot();
const live: Destroyable[] = [];

afterEach(() => {
  live.splice(0).forEach((inspector) => inspector.destroy());
  document.body.replaceChildren();
});

async function legacy(): Promise<Destroyable> {
  const instance = new OriginalDevInspector({ enabled: true });
  live.push(instance);
  await new Promise<void>((resolve) => instance.on('inspector:ready', () => resolve()));
  return instance;
}

function modern(): DevInspector {
  const instance = new DevInspector({ enabled: true });
  live.push(instance);
  return instance;
}

function destroy(instance: Destroyable) {
  instance.destroy();
  live.splice(live.indexOf(instance), 1);
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ])
  );
}

/** A real request through every patched network API still works. */
async function exercise(wsUrl?: string) {
  const response = await fetch('/__test/status?code=200');
  expect(response.status).toBe(200);
  const xhr = new XMLHttpRequest();
  xhr.open('GET', '/__test/status?code=204');
  xhr.setRequestHeader('x-test', '1');
  await new Promise((resolve) => {
    xhr.addEventListener('loadend', resolve);
    xhr.send();
  });
  expect(xhr.status).toBe(204);
  expect(navigator.sendBeacon('/__test/status?code=204', 'beacon')).toBe(true);
  console.log('exercise');
  if (wsUrl) expect(new WebSocket(wsUrl)).toBeInstanceOf(WebSocket);
}

describe('destroy() restores the native APIs', () => {
  test('one inspector of each kind', async () => {
    const modernInspector = modern();
    expect(window.fetch).not.toBe(native.fetch);
    expect(console.log).not.toBe(native['console.log']);
    destroy(modernInspector);
    for (const [key, value] of Object.entries(snapshot())) expect(value, key).toBe(native[key]);

    const legacyInspector = await legacy();
    expect(window.WebSocket).not.toBe(native.WebSocket);
    expect(navigator.sendBeacon).not.toBe(native.sendBeacon);
    destroy(legacyInspector);
    for (const [key, value] of Object.entries(snapshot())) expect(value, key).toBe(native[key]);
  });

  const kinds = ['modern A', 'modern B', 'modern C', 'legacy'] as const;

  test.each(permutations([...kinds]).map((order) => [order.join(' → '), order]))(
    'created in order, destroyed %s',
    async (_name, order) => {
      const instances = new Map<string, Destroyable>();
      for (const kind of kinds) instances.set(kind, kind === 'legacy' ? await legacy() : modern());
      await exercise();
      const seen = order.map((kind) => {
        destroy(instances.get(kind)!);
        return snapshot();
      });
      for (const [key, value] of Object.entries(seen.at(-1)!)) expect(value, key).toBe(native[key]);
      // Nothing is listening any more: the APIs work and nothing is captured.
      await exercise();
      expect(document.querySelector('.devinspector-panel')).toBeNull();
      expect(document.querySelector('.devinspector-widget')).toBeNull();
    }
  );

  test('a wrapper installed by the page between inspectors stays, and passes through', async () => {
    const first = modern();
    const legacyInspector = await legacy();
    const beneath = window.fetch;
    const calls: string[] = [];
    const beneathLog = console.log;
    const pageFetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      calls.push('fetch');
      return Reflect.apply<unknown, Parameters<typeof fetch>, Promise<Response>>(
        beneath,
        this,
        args
      );
    };
    const pageLog = function (this: unknown, ...args: unknown[]) {
      calls.push('log');
      return Reflect.apply(beneathLog, this, args) as unknown;
    };
    window.fetch = pageFetch;
    console.log = pageLog;
    const last = modern();
    const captured: string[] = [];
    first.on('network:request', () => captured.push('first'));
    last.on('network:request', () => captured.push('last'));

    destroy(first);
    destroy(last);
    destroy(legacyInspector);
    // The page's wrappers are not the inspector's to remove.
    expect(window.fetch).toBe(pageFetch);
    expect(console.log).toBe(pageLog);
    for (const key of ['open', 'send', 'WebSocket', 'console.warn', 'console.error'])
      expect(snapshot()[key], key).toBe(native[key]);

    await exercise();
    expect(calls).toEqual(['fetch', 'log']);
    expect(captured).toEqual([]);

    // When the page takes its wrappers off, the dead inspector wrappers under them pass through.
    window.fetch = beneath;
    console.log = beneathLog;
    expect((await fetch('/__test/status?code=200')).status).toBe(200);
  });
});
