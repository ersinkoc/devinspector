import { OriginalDevInspector, SimpleDevInspector } from '../../src/index';
import { FetchInterceptor } from '../../src/monitors/network/fetch-interceptor';
import { WebSocketMonitor } from '../../src/monitors/network/websocket-monitor';
import { XHRInterceptor } from '../../src/monitors/network/xhr-interceptor';
import { ConsoleInterceptor } from '../../src/monitors/console/console-interceptor';
import { MainPanel } from '../../src/ui/components/main-panel';
import { ErrorMonitor } from '../../src/monitors/error/error-monitor';
import { ErrorTracker, type ErrorInfo } from '../../src/monitors/error/error-tracker';

const wait = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A WebSocket stand-in whose constants are read-only, exactly like the native one. */
function fakeWebSocketClass() {
  class FakeWebSocket extends EventTarget {
    readyState = 0;
    sent: unknown[] = [];
    constructor(
      public url: string,
      public protocols?: string | string[]
    ) {
      super();
    }
    send(data: unknown) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
  }
  for (const [name, value] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) {
    Object.defineProperty(FakeWebSocket, name, {
      value,
      writable: false,
      enumerable: true,
      configurable: false,
    });
  }
  return FakeWebSocket as unknown as typeof WebSocket;
}

describe('legacy OriginalDevInspector', () => {
  let savedWebSocket: typeof WebSocket;

  beforeEach(() => {
    savedWebSocket = window.WebSocket;
    window.WebSocket = fakeWebSocketClass();
    window.fetch = async () => new Response('ok');
    vi.stubGlobal(
      'requestAnimationFrame',
      (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 16) as unknown as number
    );
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    OriginalDevInspector.getInstance()?.destroy();
    vi.unstubAllGlobals();
    window.WebSocket = savedWebSocket;
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  async function started(config = {}) {
    const ready = vi.fn();
    const inspector = new OriginalDevInspector({ enabled: true, ...config });
    inspector.on('inspector:ready', ready);
    await vi.waitFor(() => expect(ready).toHaveBeenCalled());
    return inspector;
  }

  it('initialises in a browser whose WebSocket constants are read-only', async () => {
    const onError = vi.fn();
    const inspector = await started({ onError });
    expect(onError).not.toHaveBeenCalled();
    const ws = new window.WebSocket('ws://example.test');
    expect(ws).toBeInstanceOf(window.WebSocket);
    expect(window.WebSocket.OPEN).toBe(1);
    inspector.destroy();
  });

  it('renders captured values as text in its UI', async () => {
    const inspector = await started();
    inspector.show();
    console.log('<img src=x id="legacy-xss" onerror="alert(1)">');
    await window.fetch('/q?<img id="legacy-url">');
    window.dispatchEvent(new ErrorEvent('error', { message: '<img id="legacy-error">' }));
    expect(document.getElementById('legacy-xss')).toBeNull();
    expect(document.getElementById('legacy-url')).toBeNull();
    expect(document.getElementById('legacy-error')).toBeNull();
    expect(document.querySelector('.devinspector-console-list')?.textContent).toContain(
      '<img src=x id="legacy-xss"'
    );
  });

  it('does not recurse when a console:log listener logs', async () => {
    const inspector = await started();
    let calls = 0;
    inspector.on('console:log', () => {
      calls++;
      if (calls < 1000) console.info('from listener');
    });
    console.info('outer');
    expect(calls).toBe(1);
  });

  it('destroy() restores fetch, XHR, console and WebSocket', async () => {
    const fetchBefore = window.fetch;
    const openBefore = XMLHttpRequest.prototype.open;
    const logBefore = console.log;
    const wsBefore = window.WebSocket;
    const inspector = await started();
    expect(window.fetch).not.toBe(fetchBefore);
    inspector.destroy();
    expect(window.fetch).toBe(fetchBefore);
    expect(XMLHttpRequest.prototype.open).toBe(openBefore);
    expect(console.log).toBe(logBefore);
    expect(window.WebSocket).toBe(wsBefore);
  });

  it('a destroy() during the asynchronous init leaves nothing patched', async () => {
    const fetchBefore = window.fetch;
    const logBefore = console.log;
    const inspector = new OriginalDevInspector({ enabled: true });
    inspector.destroy();
    await wait(20);
    expect(window.fetch).toBe(fetchBefore);
    expect(console.log).toBe(logBefore);
    expect(document.querySelector('.devinspector')).toBeNull();
  });

  it('show() after a failed init does not retry in a loop and cleans up', async () => {
    vi.unstubAllGlobals(); // no requestAnimationFrame -> the performance monitor throws during init
    vi.stubGlobal('requestAnimationFrame', undefined);
    const fetchBefore = window.fetch;
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const inspector = new OriginalDevInspector({ enabled: false });
    inspector.show();
    await wait(50);
    expect(
      report.mock.calls.filter((call) => String(call[0]).includes('Failed to initialize'))
    ).toHaveLength(1);
    expect(window.fetch).toBe(fetchBefore);
    inspector.destroy();
  });

  it('stores each network request once and updates it in place', async () => {
    const inspector = await started();
    await window.fetch('/once');
    await wait(10);
    const entries = inspector.getStorage('network').getAll();
    expect(entries).toHaveLength(1);
    expect(entries[0].status).toBe(200);
  });

  it('bounds the network monitor bookkeeping by maxNetworkEntries', async () => {
    const inspector = await started({ maxNetworkEntries: 5 });
    for (let i = 0; i < 20; i++) await window.fetch(`/r${i}`);
    expect(inspector.getMonitor('network').getEntries()).toHaveLength(5);
  });

  it('records WebSocket connections and stops after destroy(), across instances', async () => {
    const wsBefore = window.WebSocket;
    for (let round = 0; round < 2; round++) {
      const inspector = await started();
      expect(window.WebSocket).not.toBe(wsBefore);
      const ws = new window.WebSocket(`ws://example.test/${round}`);
      expect(ws).toBeInstanceOf(wsBefore);
      const sockets = () =>
        inspector
          .getStorage('network')
          .getAll()
          .filter((entry: { type: string }) => entry.type === 'websocket');
      expect(sockets()).toHaveLength(1);
      inspector.destroy();
      expect(window.WebSocket).toBe(wsBefore);
      new window.WebSocket('ws://example.test/after');
      expect(sockets()).toHaveLength(1);
    }
  });

  it('destroy() removes its UI, styles, timers and listeners', async () => {
    const setInterval = vi.spyOn(window, 'setInterval');
    const clearInterval = vi.spyOn(window, 'clearInterval');
    const inspector = await started();
    inspector.show();
    expect(document.querySelector('.devinspector')).not.toBeNull();
    expect(document.head.querySelector('style')).not.toBeNull();
    const intervals = setInterval.mock.results.map((result) => result.value as number);
    const errorsBefore = inspector.getStorage('error').getSize();
    inspector.destroy();
    expect(document.body.children).toHaveLength(0);
    expect(document.head.querySelector('style')).toBeNull();
    for (const id of intervals) expect(clearInterval).toHaveBeenCalledWith(id);
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.dispatchEvent(new ErrorEvent('error', { message: 'after destroy' }));
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true })
    );
    expect(inspector.getStorage('error').getSize()).toBe(errorsBefore);
    expect(report).not.toHaveBeenCalled();
    expect(document.body.children).toHaveLength(0);
  });

  it('leaves window.onerror to the page and reports each error once', async () => {
    const previous = () => false;
    window.onerror = previous;
    try {
      const inspector = await started();
      inspector.show();
      expect(window.onerror).toBe(previous);
      const events: string[] = [];
      inspector.on('error:uncaught', () => events.push('uncaught'));
      inspector.on('error:caught', () => events.push('caught'));
      const shown = () => document.querySelectorAll('.devinspector-error-message').length;
      window.dispatchEvent(new ErrorEvent('error', { message: 'boom', error: new Error('boom') }));
      await wait(0);
      expect(events).toEqual(['uncaught']);
      expect(inspector.getStorage('error').getSize()).toBe(1);
      expect(shown()).toBe(1);

      // jsdom has no PromiseRejectionEvent; browsers dispatch one per rejection.
      class RejectionEvent extends Event {
        constructor(
          type: string,
          public reason: unknown,
          public promise: Promise<unknown>
        ) {
          super(type);
        }
      }
      vi.stubGlobal('PromiseRejectionEvent', RejectionEvent);
      const reason = new Error('rejected');
      const promise = Promise.reject(reason);
      promise.catch(() => undefined);
      window.dispatchEvent(new RejectionEvent('unhandledrejection', reason, promise));
      await wait(0);
      expect(events).toEqual(['uncaught', 'uncaught']);
      expect(inspector.getStorage('error').getSize()).toBe(2);
      expect(shown()).toBe(2);

      inspector.destroy();
      expect(window.onerror).toBe(previous);
    } finally {
      window.onerror = null;
    }
  });

  it('destroy() disables and uninstalls plugins, including one still installing', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const order: string[] = [];
    const plugin = (name: string, install: () => void | Promise<void> = () => undefined) => ({
      name,
      version: '1',
      install,
      disable: () => void order.push(`disable ${name}`),
      uninstall: () => void order.push(`uninstall ${name}`),
    });
    const inspector = await started({ plugins: [plugin('configured')] });
    await inspector.use(plugin('used'));
    let finishInstall!: () => void;
    const pending = inspector.use(
      plugin('slow', () => new Promise<void>((resolve) => (finishInstall = resolve)))
    );
    inspector.destroy();
    await wait(0);
    expect(order).toEqual([
      'disable configured',
      'uninstall configured',
      'disable used',
      'uninstall used',
    ]);
    finishInstall();
    await expect(pending).rejects.toThrow('destroyed');
    expect(order.slice(4)).toEqual(['disable slow', 'uninstall slow']);
    await expect(inspector.use(plugin('late'))).rejects.toThrow('destroyed');
    expect(report).not.toHaveBeenCalled();
  });
});

describe('legacy FetchInterceptor', () => {
  it('returns streaming responses immediately and previews bodies with a cap', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: 1\n\n'));
      },
    });
    const big = 'x'.repeat(200_000);
    const responses = [
      new Response(stream, { headers: { 'content-type': 'text/event-stream' } }),
      new Response(big, { headers: { 'content-type': 'text/plain' } }),
      new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }),
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'application/octet-stream', 'content-length': '3' },
      }),
    ];
    window.fetch = async () => responses.shift()!;
    const onResponse = vi.fn();
    const interceptor = new FetchInterceptor({ onResponse });
    interceptor.install();
    try {
      const sse = await Promise.race([window.fetch('/events'), wait(500).then(() => null)]);
      expect(sse).not.toBeNull();
      const text = await (await window.fetch('/big')).text();
      expect(text).toHaveLength(200_000);
      await window.fetch('/json', {
        method: 'POST',
        body: JSON.stringify({ b: 2 }),
        headers: { 'content-type': 'application/json' },
      });
      await window.fetch('/bin');
      await vi.waitFor(() => expect(onResponse).toHaveBeenCalledTimes(4));
      // Previews are read in the background, so they may complete in any order.
      const bodies = onResponse.mock.calls.map((call) => call[0].body);
      expect(bodies).toContain('[Event stream]');
      expect(bodies).toContainEqual({ a: 1 });
      expect(bodies).toContain('[Binary data: 3 bytes]');
      const preview = bodies.find((body) => typeof body === 'string' && body.startsWith('xxx'));
      expect(preview.length).toBeLessThan(70_000);
      expect(preview).toMatch(/\[truncated\]$/);
    } finally {
      interceptor.uninstall();
    }
  });

  it('rethrows network errors and only uninstalls its own wrapper', async () => {
    const failure = new TypeError('offline');
    const base = (async () => {
      throw failure;
    }) as typeof fetch;
    window.fetch = base;
    const onError = vi.fn();
    const interceptor = new FetchInterceptor({ onError });
    interceptor.install();
    await expect(window.fetch('/x')).rejects.toBe(failure);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'offline' }));
    const other = vi.fn();
    window.fetch = other;
    interceptor.uninstall();
    expect(window.fetch).toBe(other);
    window.fetch = base;
  });

  it('calls the real fetch at once for a streaming Request body', async () => {
    const calls: string[] = [];
    window.fetch = async (input: RequestInfo | URL) => {
      calls.push((input as Request).url);
      return new Response('ok');
    };
    const onRequest = vi.fn();
    const onResponse = vi.fn();
    const interceptor = new FetchInterceptor({ onRequest, onResponse });
    interceptor.install();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (step++ === 0) controller.enqueue(new TextEncoder().encode('chunk-1\n'));
        else {
          await gate;
          controller.close();
        }
      },
    });
    try {
      const pending = window.fetch(
        new Request('https://app.test/upload', {
          method: 'POST',
          body,
          headers: { 'content-type': 'text/plain' },
          duplex: 'half',
        } as RequestInit)
      );
      expect(calls).toEqual(['https://app.test/upload']);
      expect(await (await pending).text()).toBe('ok');
      expect(onRequest).not.toHaveBeenCalled(); // preview waits for the stream, the page does not
      release();
      await vi.waitFor(() => expect(onResponse).toHaveBeenCalled());
      expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({ body: 'chunk-1\n' }));
      expect(onRequest.mock.invocationCallOrder[0]).toBeLessThan(
        onResponse.mock.invocationCallOrder[0]!
      );
    } finally {
      release();
      interceptor.uninstall();
    }
  });

  it('reads Request bodies from a clone', async () => {
    const original = vi.fn(
      async (input: RequestInfo | URL) => new Response(await (input as Request).text())
    );
    window.fetch = original;
    const onRequest = vi.fn();
    const interceptor = new FetchInterceptor({ onRequest });
    interceptor.install();
    try {
      const response = await window.fetch(
        new Request('https://app.test/p', {
          method: 'POST',
          body: 'hello',
          headers: { 'content-type': 'text/plain' },
        })
      );
      expect(await response.text()).toBe('hello');
      await vi.waitFor(() =>
        expect(onRequest).toHaveBeenCalledWith(
          expect.objectContaining({ method: 'POST', body: 'hello' })
        )
      );
    } finally {
      interceptor.uninstall();
    }
  });
});

describe('legacy WebSocketMonitor / XHRInterceptor / ConsoleInterceptor', () => {
  it('WebSocketMonitor wraps and restores the constructor', () => {
    const Native = fakeWebSocketClass();
    window.WebSocket = Native;
    const onMessage = vi.fn();
    const onStatusChange = vi.fn();
    const monitor = new WebSocketMonitor({ onMessage, onStatusChange });
    monitor.install();
    const ws = new window.WebSocket('ws://example.test', 'proto');
    expect(ws).toBeInstanceOf(Native);
    expect(ws).toBeInstanceOf(window.WebSocket);
    ws.send('{"a":1}');
    ws.dispatchEvent(new MessageEvent('message', { data: 'hi' }));
    ws.close();
    expect(onMessage).toHaveBeenCalledTimes(2);
    expect(onStatusChange).toHaveBeenCalledWith(expect.objectContaining({ status: 'closed' }));
    expect(monitor.getActiveConnections()).toHaveLength(0);
    monitor.uninstall();
    expect(window.WebSocket).toBe(Native);
  });

  it('WebSocketMonitor keeps subclasses intact', () => {
    const Native = fakeWebSocketClass();
    window.WebSocket = Native;
    const onConnection = vi.fn();
    const monitor = new WebSocketMonitor({ onConnection });
    monitor.install();
    try {
      class Reconnecting extends window.WebSocket {
        hello() {
          return 'hi';
        }
      }
      const ws = new Reconnecting('ws://example.test/sub');
      expect(ws).toBeInstanceOf(Reconnecting);
      expect(ws).toBeInstanceOf(Native);
      expect(ws.hello()).toBe('hi');
      expect(onConnection).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'ws://example.test/sub' })
      );
    } finally {
      monitor.uninstall();
    }
  });

  it('uninstalled wrappers that someone else wrapped stop reporting', async () => {
    const Native = fakeWebSocketClass();
    window.WebSocket = Native;
    window.fetch = async () => new Response('ok');
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    const onConnection = vi.fn();
    const onRequest = vi.fn();
    const first = new WebSocketMonitor({ onConnection });
    const second = new WebSocketMonitor({ onConnection });
    const fetchInterceptor = new FetchInterceptor({ onRequest });
    const xhrInterceptor = new XHRInterceptor({ onRequest });
    first.install();
    second.install();
    fetchInterceptor.install();
    xhrInterceptor.install();
    const ourFetch = window.fetch;
    window.fetch = (...args: Parameters<typeof fetch>) => ourFetch(...args);
    const ourSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: unknown[]) {
      return (ourSend as (...a: unknown[]) => void).apply(this, args);
    };
    try {
      first.uninstall(); // still wrapped by `second`
      fetchInterceptor.uninstall();
      xhrInterceptor.uninstall();
      new window.WebSocket('ws://example.test/a');
      expect(onConnection).toHaveBeenCalledTimes(1); // `second` only
      second.uninstall();
      new window.WebSocket('ws://example.test/b');
      expect(onConnection).toHaveBeenCalledTimes(1);
      expect(await (await window.fetch('/x')).text()).toBe('ok');
      const xhr = new XMLHttpRequest();
      xhr.open('GET', 'data:text/plain,a');
      xhr.send();
      expect(onRequest).not.toHaveBeenCalled();
    } finally {
      XMLHttpRequest.prototype.open = open;
      XMLHttpRequest.prototype.send = send;
    }
  });

  it('XHRInterceptor reports a reused request once and closes one cancelled by open()', () => {
    /** Spec behaviour: open() on a request in flight cancels it without abort/loadend. */
    class SpecXHR extends EventTarget {
      static readonly DONE = 4;
      readyState = 0;
      status = 0;
      statusText = '';
      responseType = '';
      responseText = 'ok';
      upload = new EventTarget();
      private inFlight = false;
      open(_method: string, _url: string) {
        this.inFlight = false;
        this.readyState = 1;
      }
      setRequestHeader() {}
      getAllResponseHeaders() {
        return '';
      }
      send() {
        if (this.inFlight) throw new DOMException('already sent', 'InvalidStateError');
        this.inFlight = true;
      }
      complete() {
        this.inFlight = false;
        this.readyState = 4;
        this.status = 200;
        this.dispatchEvent(
          new ProgressEvent('progress', { lengthComputable: true, loaded: 1, total: 1 })
        );
        this.dispatchEvent(new Event('load'));
        this.dispatchEvent(new Event('loadend'));
      }
    }
    vi.stubGlobal('XMLHttpRequest', SpecXHR);
    const requests: string[] = [];
    const responses: string[] = [];
    const errors: string[] = [];
    const progress: string[] = [];
    const interceptor = new XHRInterceptor({
      onRequest: (request) => requests.push(request.id),
      onResponse: (response) => responses.push(response.id),
      onError: (error) => errors.push(`${error.id} ${error.message}`),
      onProgress: (event) => progress.push(event.id),
    });
    interceptor.install();
    try {
      const xhr = new XMLHttpRequest() as unknown as SpecXHR;
      for (let i = 0; i < 3; i++) {
        xhr.open('GET', `/r${i}`);
        xhr.send();
        xhr.complete();
      }
      expect(responses).toEqual(requests);
      expect(progress).toEqual(requests);

      xhr.open('GET', '/cancelled');
      xhr.send();
      expect(() => xhr.send()).toThrow(); // second send() while in flight: not tracked
      expect(requests).toHaveLength(4);
      const cancelled = requests[3]!;
      xhr.open('GET', '/next'); // cancels the request in flight
      expect(errors).toEqual([`${cancelled} Request aborted`]);
      xhr.send();
      xhr.complete();
      expect(responses).toEqual([...requests.slice(0, 3), requests[4]]);
    } finally {
      interceptor.uninstall();
      vi.unstubAllGlobals();
    }
  });

  it('restores the original APIs when monitors are uninstalled in any order', () => {
    const Native = fakeWebSocketClass();
    window.WebSocket = Native;
    const baseFetch = async () => new Response('ok');
    window.fetch = baseFetch;
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    const log = console.log;
    const monitors = () => [
      new FetchInterceptor(),
      new XHRInterceptor(),
      new WebSocketMonitor(),
      new ConsoleInterceptor(),
    ];
    const first = monitors();
    first.forEach((monitor) => monitor.install());
    const second = monitors();
    second.forEach((monitor) => monitor.install());
    first.forEach((monitor) => monitor.uninstall());
    second.forEach((monitor) => monitor.uninstall());
    expect(window.fetch).toBe(baseFetch);
    expect(XMLHttpRequest.prototype.open).toBe(open);
    expect(XMLHttpRequest.prototype.send).toBe(send);
    expect(window.WebSocket).toBe(Native);
    expect(console.log).toBe(log);
  });

  it('XHRInterceptor restores only methods it still owns', () => {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    const interceptor = new XHRInterceptor({});
    interceptor.install();
    expect(XMLHttpRequest.prototype.open).not.toBe(open);
    const foreign = function (this: XMLHttpRequest) {};
    XMLHttpRequest.prototype.send = foreign;
    interceptor.uninstall();
    expect(XMLHttpRequest.prototype.open).toBe(open);
    expect(XMLHttpRequest.prototype.send).toBe(foreign);
    XMLHttpRequest.prototype.send = send;
  });

  it('XHRInterceptor passes open() arguments through as given (async: undefined means synchronous)', () => {
    const open = XMLHttpRequest.prototype.open;
    const calls: unknown[][] = [];
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      calls.push(args);
    };
    const interceptor = new XHRInterceptor({});
    interceptor.install();
    try {
      const xhr = new XMLHttpRequest();
      // WebIDL converts an explicit undefined `async` to false; defaulting it to true
      // turned such synchronous requests into asynchronous ones.
      (xhr.open as (...args: unknown[]) => void)('GET', '/a', undefined);
      xhr.open('POST', '/b');
      xhr.open('PUT', '/c', false, 'user', null);
      expect(calls).toEqual([
        ['GET', '/a', undefined],
        ['POST', '/b'],
        ['PUT', '/c', false, 'user', null],
      ]);
    } finally {
      interceptor.uninstall();
      XMLHttpRequest.prototype.open = open;
    }
  });

  it('ConsoleInterceptor passes results through and captures caller frames', () => {
    const saved = console.error;
    console.error = vi.fn(() => 'r');
    const onLog = vi.fn();
    const interceptor = new ConsoleInterceptor({ onLog });
    interceptor.install();
    try {
      expect((console.error as unknown as () => unknown)()).toBe('r');
      const entry = onLog.mock.calls[0]![0];
      expect(entry.stack[0]).not.toMatch(/console-interceptor/);
    } finally {
      interceptor.uninstall();
      console.error = saved;
    }
  });
});

describe('legacy ErrorMonitor / ErrorTracker', () => {
  const fakeInspector = {
    getStorage: () => ({ push() {}, clear() {} }),
    getEvents: () => ({ emit() {} }),
    getConfig: () => ({ enabled: false }),
  } as never;

  afterEach(() => {
    window.onerror = null;
    window.onunhandledrejection = null;
  });

  it('stop() restores only the handlers it still owns and removes its listeners', () => {
    const monitor = new ErrorMonitor(fakeInspector);
    const track = vi.spyOn(
      (monitor as unknown as { errorTracker: ErrorTracker }).errorTracker,
      'trackError'
    );
    monitor.start();
    const app = () => false;
    window.onunhandledrejection = app;
    window.dispatchEvent(new ErrorEvent('error', { message: 'while running' }));
    const calls = track.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    monitor.stop();
    expect(window.onerror).toBeNull();
    expect(window.onunhandledrejection).toBe(app);
    window.dispatchEvent(new ErrorEvent('error', { message: 'after stop' }));
    expect(track).toHaveBeenCalledTimes(calls);
  });

  it('tracks rejection-shaped events in a runtime without PromiseRejectionEvent', () => {
    expect(typeof (globalThis as Record<string, unknown>).PromiseRejectionEvent).toBe('undefined');
    const seen: ErrorInfo[] = [];
    const tracker = new ErrorTracker((info) => seen.push(info));
    const reason = new Error('rejected');
    tracker.trackError(
      Object.assign(new Event('unhandledrejection'), {
        reason,
      }) as unknown as PromiseRejectionEvent,
      'unhandledRejection'
    );
    tracker.trackError(
      Object.assign(new Event('unhandledrejection'), {
        reason: 'plain value',
      }) as unknown as PromiseRejectionEvent,
      'unhandledRejection'
    );
    expect(seen.map((info) => [info.type, info.message])).toEqual([
      ['unhandledRejection', 'rejected'],
      ['unhandledRejection', 'plain value'],
    ]);
    expect(seen[0]!.errorObject).toBe(reason);
  });

  it('groups, de-duplicates and ignores errors', () => {
    const seen: ErrorInfo[] = [];
    const tracker = new ErrorTracker((info) => seen.push(info));
    const error = new Error('Request 42 failed');
    tracker.trackError(error);
    tracker.trackError(error); // same object: tracked once
    tracker.trackError(new Error('Request 43 failed')); // same group after normalisation
    tracker.trackError(new Error('ResizeObserver loop limit exceeded')); // ignored by default
    tracker.addIgnorePattern(/^noise/);
    tracker.trackError(new Error('noise here'));
    tracker.trackError(
      new ErrorEvent('error', { message: 'from ext', filename: 'chrome-extension://x/a.js' })
    );
    tracker.trackError(
      new ErrorEvent('error', { message: 'Event error', filename: 'app.js', lineno: 3 })
    );
    expect(seen.map((info) => info.message)).toEqual([
      'Request 42 failed',
      'Request 43 failed',
      'Event error',
    ]);
    expect(seen[0]!.groupId).toBe(seen[1]!.groupId);
    expect(seen[2]).toMatchObject({ source: 'app.js', lineno: 3 });
    const stats = tracker.getErrorStats();
    expect(stats).toMatchObject({ totalErrors: 3, totalGroups: 2 });
    expect(tracker.getGroup(seen[0]!.groupId!)?.count).toBe(2);
    expect(tracker.getGroups()).toHaveLength(2);
    tracker.clearGroups();
    expect(tracker.getGroups()).toEqual([]);
  });
});

describe('PluginSystem', () => {
  it('removes a plugin whose uninstall() throws and still reports the error', async () => {
    const inspector = new OriginalDevInspector({ enabled: false });
    const system = inspector.getPluginSystem();
    const unregistered = vi.fn();
    inspector.on('plugin:unregistered', unregistered);
    const broken = {
      name: 'broken',
      version: '1',
      install: () => undefined,
      uninstall: () => {
        throw new Error('nope');
      },
    };
    await system.register(broken);
    await expect(system.unregister('broken')).rejects.toThrow('nope');
    expect(system.has('broken')).toBe(false);
    expect(system.isActive('broken')).toBe(false);
    expect(unregistered).toHaveBeenCalledWith({ name: 'broken' });
    await system.register({ ...broken, uninstall: () => undefined }); // the name is free again
    expect(system.has('broken')).toBe(true);
    inspector.destroy();
  });

  it('legacy inspector falls back to the default limits for invalid entry limits', () => {
    const inspector = new OriginalDevInspector({
      enabled: false,
      maxNetworkEntries: -1,
      maxConsoleEntries: Number.NaN,
      maxErrorEntries: 0,
    });
    expect(inspector.getConfig()).toMatchObject({
      maxNetworkEntries: 1000,
      maxConsoleEntries: 500,
      maxErrorEntries: 0,
    });
    inspector.getStorage('error').push({ message: 'x' });
    expect(inspector.getStorage('error').getSize()).toBe(0);
    inspector.destroy();
  });
});

describe('legacy MainPanel', () => {
  it('removes its document listeners on destroy', () => {
    const inspector = new OriginalDevInspector({ enabled: false });
    const remove = vi.spyOn(document, 'removeEventListener');
    const panel = new MainPanel(inspector);
    panel.destroy();
    expect(remove.mock.calls.map((call) => call[0])).toEqual(
      expect.arrayContaining(['mousemove', 'mouseup'])
    );
    inspector.destroy();
  });
});

describe('SimpleDevInspector', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('uses no inline event handlers and cleans up its hotkey', () => {
    const inspector = new SimpleDevInspector({ enabled: true });
    expect(document.querySelector('[onclick]')).toBeNull();
    const panel = document.querySelector('.devinspector-panel') as HTMLElement;
    inspector.show();
    (panel.querySelector('.devinspector-close') as HTMLElement).click();
    expect(panel.style.display).toBe('none');
    inspector.destroy();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'D', ctrlKey: true, shiftKey: true })
    );
    expect(panel.style.display).toBe('none');
  });
});

describe('legacy inspectors: options passed as undefined keep their defaults', () => {
  it('SimpleDevInspector still renders, positioned, with enabled/position undefined', () => {
    const before = document.body.children.length;
    const inspector = new SimpleDevInspector({ enabled: undefined, position: undefined });
    expect(document.body.children.length).toBeGreaterThan(before);
    expect((document.body.lastElementChild as HTMLElement).style.cssText).toContain('right: 20px');
    inspector.destroy();
  });

  it('OriginalDevInspector keeps top-level and nested defaults', () => {
    const inspector = new OriginalDevInspector({
      enabled: false,
      position: undefined,
      theme: undefined,
      hotkeys: { toggle: undefined },
      features: { network: undefined, console: false },
      networkFilters: { hideAssets: undefined },
    });
    const config = inspector.getConfig();
    expect(config.position).toBe('bottom-right');
    expect(config.theme).toBe('auto');
    expect(config.hotkeys).toEqual({ toggle: 'ctrl+shift+d', minimize: 'ctrl+shift+m' });
    expect(config.features.network).toBe(true);
    expect(config.features.console).toBe(false);
    expect(config.networkFilters.hideAssets).toBe(false);
    inspector.destroy();
  });
});
