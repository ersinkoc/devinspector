import { OriginalDevInspector, SimpleDevInspector } from '../../src/index';
import { FetchInterceptor } from '../../src/monitors/network/fetch-interceptor';
import { WebSocketMonitor } from '../../src/monitors/network/websocket-monitor';
import { XHRInterceptor } from '../../src/monitors/network/xhr-interceptor';
import { ConsoleInterceptor } from '../../src/monitors/console/console-interceptor';
import { MainPanel } from '../../src/ui/components/main-panel';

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
      expect(onRequest).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'POST', body: 'hello' })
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
