import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import DevInspector, {
  BasePlugin,
  EnhancedDevInspector,
  VERSION,
  type InspectorExport,
} from '../../src/index';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function okFetch(body: BodyInit | null = 'ok', init: ResponseInit = { status: 200 }) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(body, init));
}

describe('DevInspector (default export)', () => {
  const created: EnhancedDevInspector[] = [];
  let baseFetch: typeof fetch;

  const make = (config: ConstructorParameters<typeof DevInspector>[0] = {}) => {
    const inspector = new DevInspector({ enabled: true, ...config });
    created.push(inspector);
    return inspector;
  };

  beforeEach(() => {
    baseFetch = okFetch();
    window.fetch = baseFetch;
  });

  afterEach(() => {
    created.splice(0).forEach((inspector) => inspector.destroy());
    document.body.innerHTML = '';
  });

  it('is the same class as the named exports', () => {
    expect(DevInspector).toBe(EnhancedDevInspector);
  });

  it('VERSION matches package.json', () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });

  describe('enabled option', () => {
    it('does nothing when disabled: no DOM, no patched APIs', () => {
      const log = console.log;
      const xhrOpen = XMLHttpRequest.prototype.open;
      const inspector = make({ enabled: false });
      expect(inspector.isEnabled).toBe(false);
      expect(document.body.children).toHaveLength(0);
      expect(window.fetch).toBe(baseFetch);
      expect(console.log).toBe(log);
      expect(XMLHttpRequest.prototype.open).toBe(xhrOpen);
      inspector.show();
      inspector.track('x', 1);
      expect(inspector.getEntries('metrics')).toEqual([]);
      expect(DevInspector.getInstance()).toBeNull();
    });

    it('defaults to disabled when NODE_ENV is production', () => {
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const inspector = new DevInspector();
        created.push(inspector);
        expect(inspector.isEnabled).toBe(false);
        expect(window.fetch).toBe(baseFetch);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('defaults to enabled outside production', () => {
      vi.stubEnv('NODE_ENV', 'development');
      try {
        const inspector = new DevInspector();
        created.push(inspector);
        expect(inspector.isEnabled).toBe(true);
        expect(DevInspector.getInstance()).toBe(inspector);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe('XSS safety', () => {
    it('renders console messages as text', async () => {
      const inspector = make();
      inspector.show();
      console.log('<img src=x id="xss-console" onerror="alert(1)">');
      (document.querySelector('[data-tab="console"]') as HTMLElement).click();
      await flush();
      expect(document.getElementById('xss-console')).toBeNull();
      expect(document.querySelector('.devinspector-panel')?.textContent).toContain(
        '<img src=x id="xss-console"'
      );
    });

    it('renders request URLs, methods and details as text', async () => {
      const inspector = make();
      inspector.show();
      await window.fetch('/search?q=<img src=x id="xss-url">', { method: '<b id="xss-method">' });
      await flush();
      expect(document.getElementById('xss-url')).toBeNull();
      expect(document.getElementById('xss-method')).toBeNull();
      (document.querySelector('[data-action="select-request"]') as HTMLElement).click();
      expect(document.getElementById('xss-url')).toBeNull();
      expect(document.querySelector('.devinspector-panel')?.textContent).toContain(
        'q=<img src=x id="xss-url">'
      );
    });

    it('renders error messages and stacks as text', async () => {
      const inspector = make();
      inspector.show();
      const error = new Error('<svg id="xss-error" onload="alert(1)">');
      error.stack = '<svg id="xss-stack">';
      window.dispatchEvent(new ErrorEvent('error', { message: error.message, error }));
      (document.querySelector('[data-tab="errors"]') as HTMLElement).click();
      expect(document.getElementById('xss-error')).toBeNull();
      expect(document.getElementById('xss-stack')).toBeNull();
      expect(document.querySelector('.devinspector-panel')?.textContent).toContain(
        '<svg id="xss-error"'
      );
    });

    it('escapes imported data and metric payloads', () => {
      const inspector = make();
      inspector.import({
        data: {
          network: [
            {
              id: '"><img id="xss-id">',
              url: '<img id="xss-import">',
              method: 'GET',
              status: 200,
              timestamp: 1,
            },
          ],
          console: [],
          errors: [],
          metrics: [{ name: '<img id="xss-metric">', data: '<img id="xss-data">', timestamp: 1 }],
        },
      });
      inspector.show();
      expect(document.getElementById('xss-import')).toBeNull();
      expect(document.getElementById('xss-id')).toBeNull();
      (document.querySelector('[data-tab="performance"]') as HTMLElement).click();
      expect(document.getElementById('xss-metric')).toBeNull();
      expect(document.getElementById('xss-data')).toBeNull();
    });
  });

  describe('bounded memory', () => {
    it('keeps at most maxNetworkEntries / maxConsoleEntries / maxErrorEntries, newest first', async () => {
      const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const inspector = make({ maxNetworkEntries: 10, maxConsoleEntries: 5, maxErrorEntries: 3 });
      for (let i = 0; i < 50; i++) await window.fetch(`/api/${i}`);
      for (let i = 0; i < 50; i++) console.info(`line ${i}`);
      for (let i = 0; i < 20; i++)
        window.dispatchEvent(new ErrorEvent('error', { message: `e${i}` }));
      log.mockRestore();
      expect(inspector.getEntries('network')).toHaveLength(10);
      expect(inspector.getEntries('network')[0]!.url).toBe('/api/49');
      expect(inspector.getEntries('console')).toHaveLength(5);
      expect(inspector.getEntries('console')[0]!.message).toBe('line 49');
      expect(inspector.getEntries('errors')).toHaveLength(3);
    });

    it('caps tracked metrics and truncates huge console messages', () => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
      const inspector = make();
      for (let i = 0; i < 600; i++) inspector.track('m', i);
      expect(inspector.getEntries('metrics')).toHaveLength(500);
      console.debug('x'.repeat(50_000));
      debug.mockRestore();
      expect(inspector.getEntries('console')[0]!.message.length).toBeLessThan(10_100);
    });
  });

  describe('fetch interception', () => {
    it('returns the original Response and records method/URL of Request objects', async () => {
      const response = new Response('body', { status: 201 });
      const original = vi.fn(async () => response);
      window.fetch = original;
      const inspector = make();
      const request = new Request('https://app.test/items', { method: 'POST', body: 'x' });
      const init = { headers: { a: 'b' } };
      const result = await window.fetch(request, init);
      expect(result).toBe(response);
      expect(original).toHaveBeenCalledWith(request, init);
      const [entry] = inspector.getEntries('network');
      expect(entry).toMatchObject({
        type: 'fetch',
        method: 'POST',
        url: 'https://app.test/items',
        status: 201,
      });
      expect(typeof entry!.duration).toBe('number');
      expect(await result.text()).toBe('body');
    });

    it('records URL objects and init.method', async () => {
      const inspector = make();
      await window.fetch(new URL('https://app.test/u'), { method: 'delete' });
      expect(inspector.getEntries('network')[0]).toMatchObject({
        url: 'https://app.test/u',
        method: 'DELETE',
      });
    });

    it('does not wait for streaming bodies', async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
        },
      });
      window.fetch = async () =>
        new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      make();
      const response = await Promise.race([
        window.fetch('/events'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
      ]);
      expect(response).not.toBeNull();
      const reader = (response as Response).body!.getReader();
      const chunk = await reader.read();
      expect(new TextDecoder().decode(chunk.value)).toBe('data: 1\n\n');
      await reader.cancel();
    });

    it('rethrows the same error and records it', async () => {
      const failure = new TypeError('Failed to fetch');
      window.fetch = async () => {
        throw failure;
      };
      const inspector = make();
      const errors: unknown[] = [];
      inspector.on('network:error', (entry) => errors.push(entry));
      await expect(window.fetch('/down')).rejects.toBe(failure);
      expect(inspector.getEntries('network')[0]).toMatchObject({
        status: 'error',
        error: 'Failed to fetch',
      });
      expect(errors).toHaveLength(1);
    });

    it('passes the receiver through to the original fetch', async () => {
      let receiver: unknown;
      window.fetch = function (this: unknown) {
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        receiver = this;
        return Promise.resolve(new Response('ok'));
      };
      make();
      await window.fetch('/a');
      expect(receiver).toBe(window);
    });

    it('reports slow requests through onPerformanceIssue and performance:issue', async () => {
      const onPerformanceIssue = vi.fn();
      const inspector = make({ slowRequestThreshold: 0, onPerformanceIssue });
      const issues: unknown[] = [];
      inspector.on('performance:issue', (issue) => issues.push(issue));
      window.fetch = window.fetch.bind(window);
      await new Promise((resolve) => setTimeout(resolve, 2));
      await window.fetch('/slow');
      expect(onPerformanceIssue).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'slow-network', url: '/slow' })
      );
      expect(issues).toHaveLength(1);
    });

    it('stops recording while paused but keeps fetch working', async () => {
      const inspector = make();
      expect(inspector.toggleRecording()).toBe(false);
      expect(inspector.recording).toBe(false);
      const response = await window.fetch('/paused');
      expect(response.status).toBe(200);
      expect(inspector.getEntries('network')).toHaveLength(0);
      inspector.toggleRecording();
      await window.fetch('/resumed');
      expect(inspector.getEntries('network')).toHaveLength(1);
    });

    it('does not install the network interceptors when features.network is false', () => {
      make({ features: { network: false } });
      expect(window.fetch).toBe(baseFetch);
    });
  });

  describe('XMLHttpRequest interception', () => {
    it('keeps the constructor, instanceof and constants intact', () => {
      const Ctor = window.XMLHttpRequest;
      make();
      expect(window.XMLHttpRequest).toBe(Ctor);
      const xhr = new XMLHttpRequest();
      expect(xhr).toBeInstanceOf(XMLHttpRequest);
      expect(XMLHttpRequest.DONE).toBe(4);
    });

    it('records requests and their final status', async () => {
      const inspector = make();
      const xhr = new XMLHttpRequest();
      xhr.open('get', 'data:text/plain,hello');
      const done = new Promise((resolve) => xhr.addEventListener('loadend', resolve));
      xhr.send();
      expect(inspector.getEntries('network')[0]).toMatchObject({
        type: 'xhr',
        method: 'GET',
        status: 'pending',
      });
      await done;
      expect(xhr.responseText).toBe('hello');
      expect(inspector.getEntries('network')[0]).toMatchObject({ status: 200 });
    });

    it('records failed and aborted requests as errors', async () => {
      const inspector = make();
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'https://app.test/never');
      const done = new Promise((resolve) => xhr.addEventListener('loadend', resolve));
      xhr.send();
      xhr.abort();
      await done;
      expect(inspector.getEntries('network')[0]).toMatchObject({
        status: 'error',
        error: 'Request aborted',
      });
    });

    it('a send() that throws does not take over the request already in flight', async () => {
      const inspector = make();
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'data:text/plain,hello');
      const done = new Promise((resolve) => xhr.addEventListener('loadend', resolve));
      xhr.send();
      let thrown: unknown;
      try {
        xhr.send(); // InvalidStateError: already sent
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error).name).toBe('InvalidStateError');
      await done;
      await flush();
      const [failedSend, request] = inspector.getEntries('network');
      expect(request).toMatchObject({ url: 'data:text/plain,hello', status: 200 });
      expect(failedSend).toMatchObject({ url: 'data:text/plain,hello', status: 'error' });
      expect(failedSend!.error).toContain((thrown as Error).message);
      expect(xhr.responseText).toBe('hello');
    });
  });

  describe('XMLHttpRequest re-open()', () => {
    /** Spec behaviour: open() on a request in flight terminates it without abort/loadend events. */
    class SpecXHR extends EventTarget {
      static readonly DONE = 4;
      readyState = 0;
      status = 0;
      private inFlight = false;
      open(_method: string, _url: string) {
        this.inFlight = false;
        this.readyState = 1;
        this.status = 0;
      }
      send() {
        this.inFlight = true;
      }
      complete(status: number) {
        if (!this.inFlight) return;
        this.inFlight = false;
        this.readyState = 4;
        this.status = status;
        this.dispatchEvent(new Event('load'));
        this.dispatchEvent(new Event('loadend'));
      }
    }

    afterEach(() => vi.unstubAllGlobals());

    it('closes the entry of the request that open() terminated', () => {
      vi.stubGlobal('XMLHttpRequest', SpecXHR);
      const inspector = make();
      const byUrl = (url: string) => inspector.getEntries('network').find((e) => e.url === url);
      const xhr = new XMLHttpRequest() as unknown as SpecXHR;
      xhr.open('GET', '/first');
      xhr.send();
      xhr.open('GET', '/second');
      expect(byUrl('/first')).toMatchObject({ status: 'error', error: 'Request aborted' });
      xhr.send();
      xhr.complete(201);
      expect(byUrl('/first')).toMatchObject({ status: 'error', error: 'Request aborted' });
      expect(byUrl('/second')).toMatchObject({ status: 201 });
    });
  });

  describe('console interception', () => {
    it('calls the original with the same receiver/arguments and passes through its result', () => {
      const original = vi.fn(() => 'result');
      const saved = console.warn;
      console.warn = original;
      try {
        const inspector = make();
        const args = ['a', { b: 1 }];
        expect((console.warn as unknown as (...a: unknown[]) => unknown)(...args)).toBe('result');
        expect(original).toHaveBeenCalledWith(...args);
        expect(inspector.getEntries('console')[0]).toMatchObject({
          level: 'warn',
          message: 'a {\n  "b": 1\n}',
        });
        inspector.destroy();
        expect(console.warn).toBe(original);
      } finally {
        console.warn = saved;
      }
    });

    it('propagates exceptions from the original console method', () => {
      const saved = console.error;
      console.error = () => {
        throw new Error('console broke');
      };
      try {
        make();
        expect(() => console.error('x')).toThrow('console broke');
      } finally {
        created.splice(0).forEach((inspector) => inspector.destroy());
        console.error = saved;
      }
    });

    it('does not recurse when a console:log listener logs', () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const inspector = make();
      let calls = 0;
      inspector.on('console:log', () => {
        calls++;
        console.info('from listener');
      });
      console.info('outer');
      expect(calls).toBe(1);
      expect(inspector.getEntries('console')).toHaveLength(1);
      info.mockRestore();
    });

    it('formats circular objects, errors, bigint and symbols', () => {
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
      const inspector = make();
      const circular: Record<string, unknown> = { n: BigInt(1) };
      circular.self = circular;
      console.debug(circular, new Error('boom'), Symbol('s'), undefined, null);
      const { message } = inspector.getEntries('console')[0]!;
      expect(message).toContain('[Circular]');
      expect(message).toContain('"1n"');
      expect(message).toContain('boom');
      expect(message).toContain('Symbol(s)');
      debug.mockRestore();
    });
  });

  describe('error capture', () => {
    it('captures uncaught errors and unhandled rejections and calls onError', () => {
      const onError = vi.fn();
      const inspector = make({ onError });
      const error = new Error('kaboom');
      window.dispatchEvent(
        new ErrorEvent('error', {
          message: 'kaboom',
          error,
          filename: 'app.js',
          lineno: 3,
          colno: 4,
        })
      );
      const rejection = Object.assign(new Event('unhandledrejection'), { reason: 'plain reason' });
      window.dispatchEvent(rejection);
      const [second, first] = inspector.getEntries('errors');
      expect(first).toMatchObject({
        type: 'JavaScript Error',
        message: 'kaboom',
        filename: 'app.js',
        lineno: 3,
        colno: 4,
      });
      expect(first!.stack).toContain('kaboom');
      expect(second).toMatchObject({ type: 'Promise Rejection', message: 'plain reason' });
      expect(onError).toHaveBeenCalledWith(error);
      expect(onError).toHaveBeenCalledTimes(2);
    });

    it('omits stacks when captureStackTraces is false', () => {
      const inspector = make({ captureStackTraces: false });
      window.dispatchEvent(new ErrorEvent('error', { message: 'x', error: new Error('x') }));
      expect(inspector.getEntries('errors')[0]!.stack).toBeUndefined();
    });

    it('survives a throwing onError callback', () => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const inspector = make({
        onError: () => {
          throw new Error('callback failed');
        },
      });
      window.dispatchEvent(new ErrorEvent('error', { message: 'x' }));
      expect(inspector.getEntries('errors')).toHaveLength(1);
      expect(report).toHaveBeenCalledWith(
        '[DevInspector] A DevInspector callback threw:',
        expect.any(Error)
      );
      expect(inspector.getEntries('console')).toHaveLength(0);
    });

    it('reports a rejected async onError once instead of an unhandled rejection', async () => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const error = new Error('async callback failed');
      const onError = vi.fn(async () => {
        throw error;
      });
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- an async callback, as users pass one
      const inspector = make({ onError });
      window.dispatchEvent(new ErrorEvent('error', { message: 'x' }));
      await flush();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(report.mock.calls).toEqual([['[DevInspector] A DevInspector callback threw:', error]]);
      expect(inspector.getEntries('errors')).toHaveLength(1);
      expect(inspector.getEntries('console')).toHaveLength(0);
    });

    it('reports errors from event listeners, async ones included, without capturing them', async () => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const inspector = make();
      const syncError = new Error('sync listener');
      const asyncError = new Error('async listener');
      inspector.on('inspector:show', () => {
        throw syncError;
      });
      inspector.on('error:uncaught', async () => {
        throw asyncError;
      });
      inspector.show();
      window.dispatchEvent(new ErrorEvent('error', { message: 'x' }));
      await flush();
      expect(report.mock.calls).toEqual([
        ['[DevInspector] Error in event listener for "inspector:show":', syncError],
        ['[DevInspector] Error in event listener for "error:uncaught":', asyncError],
      ]);
      expect(inspector.getEntries('console')).toHaveLength(0);
    });
  });

  describe('destroy()', () => {
    it('restores every patched API, removes the UI and listeners, and is idempotent', () => {
      const log = console.log;
      const open = XMLHttpRequest.prototype.open;
      const send = XMLHttpRequest.prototype.send;
      const inspector = make();
      expect(window.fetch).not.toBe(baseFetch);
      expect(console.log).not.toBe(log);
      expect(document.querySelector('.devinspector-widget')).not.toBeNull();
      const destroyed = vi.fn();
      inspector.on('inspector:destroy', destroyed);
      inspector.destroy();
      inspector.destroy();
      expect(destroyed).toHaveBeenCalledTimes(1);
      expect(window.fetch).toBe(baseFetch);
      expect(console.log).toBe(log);
      expect(XMLHttpRequest.prototype.open).toBe(open);
      expect(XMLHttpRequest.prototype.send).toBe(send);
      expect(document.querySelector('.devinspector-widget')).toBeNull();
      expect(document.querySelector('.devinspector-panel')).toBeNull();
      expect(inspector.isEnabled).toBe(false);
      expect(DevInspector.getInstance()).toBeNull();
      window.dispatchEvent(new ErrorEvent('error', { message: 'after' }));
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'D', ctrlKey: true, shiftKey: true })
      );
      expect(inspector.getEntries('errors')).toHaveLength(0);
    });

    it('leaves a wrapper installed by someone else in place and passes through', async () => {
      const inspector = make();
      const ours = window.fetch;
      const thirdParty = vi.fn((...args: Parameters<typeof fetch>) => ours(...args));
      window.fetch = thirdParty;
      inspector.destroy();
      expect(window.fetch).toBe(thirdParty);
      await window.fetch('/still-works');
      expect(baseFetch).toHaveBeenCalledWith('/still-works');
      expect(inspector.getEntries('network')).toHaveLength(0);
    });

    it('restores the original APIs when several inspectors are destroyed in any order', () => {
      const log = console.log;
      const open = XMLHttpRequest.prototype.open;
      const send = XMLHttpRequest.prototype.send;
      const first = make();
      const second = make();
      const third = make();
      second.destroy();
      first.destroy();
      third.destroy();
      expect(window.fetch).toBe(baseFetch);
      expect(console.log).toBe(log);
      expect(XMLHttpRequest.prototype.open).toBe(open);
      expect(XMLHttpRequest.prototype.send).toBe(send);
    });

    it('stops the frame loop', () => {
      const raf = vi.fn((_cb: FrameRequestCallback) => 7);
      const cancel = vi.fn();
      vi.stubGlobal('requestAnimationFrame', raf);
      vi.stubGlobal('cancelAnimationFrame', cancel);
      try {
        const inspector = make();
        inspector.show();
        expect(raf).toHaveBeenCalledTimes(1);
        inspector.destroy();
        expect(cancel).toHaveBeenCalledWith(7);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('rejects use() after destroy and uninstalls plugins', async () => {
      const uninstall = vi.fn();
      const inspector = make();
      await inspector.use({ name: 'p', version: '1', install: () => undefined, uninstall });
      inspector.destroy();
      await flush();
      expect(uninstall).toHaveBeenCalled();
      await expect(
        inspector.use({ name: 'q', version: '1', install: () => undefined })
      ).rejects.toThrow('destroyed');
    });
  });

  describe('UI', () => {
    it('show/hide/toggle/minimize update the panel and emit events', () => {
      const inspector = make();
      const events: string[] = [];
      inspector.on('inspector:show', () => events.push('show'));
      inspector.on('inspector:hide', () => events.push('hide'));
      inspector.on('inspector:minimize', (minimized) => events.push(`minimize:${minimized}`));
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      const widget = document.querySelector('.devinspector-widget') as HTMLElement;
      widget.click();
      expect(panel.style.display).toBe('flex');
      expect(widget.style.display).toBe('none');
      (panel.querySelector('[data-action="minimize"]') as HTMLElement).click();
      // Sized by its header: a fixed 48px clipped the 52px header (and its buttons).
      expect(panel.style.height).toBe('auto');
      expect(panel.querySelector('[data-tab]')).toBeNull();
      inspector.minimize();
      (panel.querySelector('[data-action="close"]') as HTMLElement).click();
      expect(panel.style.display).toBe('none');
      inspector.toggle();
      inspector.toggle();
      expect(events).toEqual(['show', 'minimize:true', 'minimize:false', 'hide', 'show', 'hide']);
    });

    it('supports clearing, pausing and request details from the toolbar', async () => {
      const inspector = make();
      inspector.show();
      await window.fetch('/one');
      await flush();
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      (panel.querySelector('[data-action="select-request"]') as HTMLElement).click();
      expect(panel.textContent).toContain('Request details');
      (panel.querySelector('[data-action="close-details"]') as HTMLElement).click();
      expect(panel.textContent).not.toContain('Request details');
      (panel.querySelector('[data-action="toggle-recording"]') as HTMLElement).click();
      expect(inspector.recording).toBe(false);
      await flush();
      expect(panel.textContent).toContain('Resume');
      (panel.querySelector('[data-action="clear"]') as HTMLElement).click();
      expect(inspector.getEntries('network')).toHaveLength(0);
      for (const tab of ['console', 'performance', 'errors']) {
        (panel.querySelector(`[data-tab="${tab}"]`) as HTMLElement).click();
        (panel.querySelector('[data-action="clear"]') as HTMLElement).click();
      }
      expect(panel.textContent).toContain('No errors recorded');
    });

    it('applies position and theme', () => {
      make({ position: 'top-left', theme: 'light' });
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      expect(panel.style.top).toBe('24px');
      expect(panel.style.left).toBe('24px');
      expect(panel.style.background).toBe('rgb(255, 255, 255)');
    });

    it('hides static assets when networkFilters.hideAssets is set', async () => {
      const inspector = make({ networkFilters: { hideAssets: true } });
      inspector.show();
      await window.fetch('/app.css');
      await window.fetch('/logo.png?v=2');
      await window.fetch('/api/data');
      await flush();
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      expect(panel.querySelectorAll('[data-action="select-request"]')).toHaveLength(1);
      expect(inspector.getEntries('network')).toHaveLength(3);
    });

    it('coalesces renders of bursts into one microtask', async () => {
      vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const inspector = make();
      inspector.show();
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      const setter = vi.spyOn(Element.prototype, 'innerHTML', 'set');
      for (let i = 0; i < 200; i++) console.info(i);
      await flush();
      expect(setter.mock.contexts.filter((context) => context === panel)).toHaveLength(1);
      expect(inspector.getEntries('console')).toHaveLength(200);
    });

    it('waits for document.body before mounting', () => {
      const body = document.body;
      document.documentElement.removeChild(body);
      try {
        make();
        expect(document.querySelector('.devinspector-widget')).toBeNull();
        document.documentElement.appendChild(body);
        document.dispatchEvent(new Event('DOMContentLoaded'));
        expect(document.querySelector('.devinspector-widget')).not.toBeNull();
      } finally {
        if (!body.isConnected) document.documentElement.appendChild(body);
      }
    });
  });

  describe('hotkeys', () => {
    const press = (key: string, modifiers: KeyboardEventInit = {}) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...modifiers }));

    it('toggles with ctrl+shift+d and minimizes with ctrl+shift+m by default', () => {
      const inspector = make();
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      press('D', { ctrlKey: true, shiftKey: true });
      expect(panel.style.display).toBe('flex');
      press('M', { ctrlKey: true, shiftKey: true });
      expect(panel.style.height).toBe('auto');
      press('D', { ctrlKey: true, shiftKey: true });
      expect(panel.style.display).toBe('none');
      inspector.hide();
    });

    it('honours custom and disabled hotkeys', () => {
      make({ hotkeys: { toggle: 'Alt + I', minimize: '' } });
      const panel = document.querySelector('.devinspector-panel') as HTMLElement;
      press('D', { ctrlKey: true, shiftKey: true });
      expect(panel.style.display).toBe('none');
      press('i', { altKey: true });
      expect(panel.style.display).toBe('flex');
      press('M', { ctrlKey: true, shiftKey: true });
      expect(panel.style.height).toBe('650px');
    });
  });

  describe('events, metrics, export/import', () => {
    it('on/once/off deliver events', async () => {
      const inspector = make();
      const all = vi.fn();
      const once = vi.fn();
      const unsubscribe = inspector.on('network:request', all);
      inspector.once('network:response', once);
      await window.fetch('/1');
      await window.fetch('/2');
      unsubscribe();
      await window.fetch('/3');
      inspector.off('network:response');
      expect(all).toHaveBeenCalledTimes(2);
      expect(once).toHaveBeenCalledTimes(1);
    });

    it('track(), markStart() and markEnd() record metrics', () => {
      const inspector = make();
      const metric = vi.fn();
      const mark = vi.fn();
      inspector.on('performance:metric', metric);
      inspector.on('performance:mark', mark);
      inspector.track('custom-metric', { value: 123 });
      inspector.markStart('operation');
      const duration = inspector.markEnd('operation');
      expect(typeof duration).toBe('number');
      expect(inspector.markEnd('never-started')).toBeUndefined();
      expect(metric).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'custom-metric', data: { value: 123 } })
      );
      expect(mark).toHaveBeenCalledWith(expect.objectContaining({ name: 'operation', duration }));
      inspector.show();
      (document.querySelector('[data-tab="performance"]') as HTMLElement).click();
      expect(document.querySelector('.devinspector-panel')?.textContent).toContain('custom-metric');
    });

    it('export() and import() round-trip and validate input', async () => {
      const source = make();
      await window.fetch('/data');
      source.track('m', 1);
      const snapshot: InspectorExport = JSON.parse(JSON.stringify(source.export()));
      expect(snapshot.version).toBe(VERSION);
      source.destroy();

      const target = make({ maxNetworkEntries: 1 });
      target.import(snapshot);
      expect(target.getEntries('network')).toEqual(snapshot.data.network);
      expect(target.getEntries('metrics')[0]).toMatchObject({ name: 'm', data: 1 });
      expect(() => target.import(null)).toThrow(TypeError);
      expect(() => target.import({})).toThrow(TypeError);

      target.import(
        JSON.parse(
          '{"data":{"network":[{"__proto__":{"polluted":true},"url":1,"status":"weird"}],"console":[{"level":"evil","message":5}],"errors":[{"type":"x"}],"metrics":"nope"}}'
        )
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(target.getEntries('network')[0]).toMatchObject({
        url: '',
        status: 'error',
        method: 'GET',
      });
      expect(target.getEntries('console')[0]).toMatchObject({ level: 'log', message: '' });
      expect(target.getEntries('errors')[0]).toMatchObject({ type: 'JavaScript Error' });
      expect(target.getEntries('metrics')).toEqual([]);
    });
  });

  describe('plugins', () => {
    it('installs plugins from config and via use(), including BasePlugin subclasses (README example)', async () => {
      const seen: string[] = [];
      class MyPlugin extends BasePlugin {
        name = 'my-plugin';
        version = '1.0.0';
        override description = 'My custom plugin';

        async onInstall() {
          this.events.on('network:request', (request: { url: string }) => seen.push(request.url));
        }
      }
      const configured = vi.fn();
      const inspector = make({
        plugins: [{ name: 'configured', version: '1', install: configured }],
      });
      await inspector.use(new MyPlugin());
      await window.fetch('/plugin');
      expect(seen).toEqual(['/plugin']);
      expect(configured).toHaveBeenCalledWith(
        expect.objectContaining({ inspector, events: expect.anything() })
      );
      const context = configured.mock.calls[0]![0];
      expect(context.storage.network[0].url).toBe('/plugin');
      expect(context.storage.console).toEqual([]);
      expect(context.storage.errors).toEqual([]);
      expect(context.storage.metrics).toEqual([]);
    });

    it('uninstalls a plugin whose install() finishes after destroy()', async () => {
      let finishInstall!: () => void;
      const order: string[] = [];
      const configUninstall = vi.fn();
      const report = vi.spyOn(console, 'error');
      const inspector = make({
        plugins: [
          {
            name: 'configured',
            version: '1',
            install: () => undefined,
            uninstall: configUninstall,
          },
        ],
      });
      const pending = inspector.use({
        name: 'slow',
        version: '1',
        install: () => new Promise<void>((resolve) => (finishInstall = resolve)),
        uninstall: () => void order.push('uninstalled'),
      });
      inspector.destroy();
      await flush();
      expect(configUninstall).toHaveBeenCalledTimes(1);
      expect(order).toEqual([]);
      finishInstall();
      await expect(pending).rejects.toThrow('destroyed');
      expect(order).toEqual(['uninstalled']);
      expect(report).not.toHaveBeenCalled();
    });

    it('reports a failing config plugin instead of rejecting unhandled', async () => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      make({
        plugins: [
          {
            name: 'broken',
            version: '1',
            install: () => {
              throw new Error('nope');
            },
          },
        ],
      });
      await flush();
      expect(report).toHaveBeenCalledWith(
        '[DevInspector] Failed to register plugin:',
        expect.any(Error)
      );
    });
  });
});
