/**
 * Real-browser network checks (Chromium): the browser's own fetch,
 * XMLHttpRequest and WebSocket talking to real endpoints (see
 * vitest.config.browser.mts), which jsdom only imitates.
 * Run with `npm run test:browser`.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { commands } from 'vitest/browser';
import DevInspector, { OriginalDevInspector } from '../../src/index';
import type { InspectorNetworkEntry } from '../../src/index';

declare module 'vitest/browser' {
  interface BrowserCommands {
    wsEchoUrl(): Promise<string>;
    h2Origin(): Promise<string | null>;
  }
}

const created: { destroy(): void }[] = [];

afterEach(() => {
  created.splice(0).forEach((inspector) => inspector.destroy());
  document.body.replaceChildren();
});

function inspector(config: ConstructorParameters<typeof DevInspector>[0] = {}) {
  const instance = new DevInspector({ enabled: true, ...config });
  created.push(instance);
  return instance;
}

/** The legacy inspector initialises asynchronously; resolves once its monitors are installed. */
async function legacyInspector() {
  const instance = new OriginalDevInspector({ enabled: true });
  created.push(instance);
  await new Promise<void>((resolve) => instance.on('inspector:ready', () => resolve()));
  return instance;
}

const latest = (instance: DevInspector) => instance.getEntries('network')[0];

async function settled(instance: DevInspector, count = 1): Promise<InspectorNetworkEntry[]> {
  await expect
    .poll(() =>
      instance
        .getEntries('network')
        .slice(0, count)
        .every((entry) => entry.status !== 'pending')
    )
    .toBe(true);
  return instance.getEntries('network').slice(0, count);
}

let streamId = 0;
const nextStreamId = () => `${Date.now()}-${++streamId}`;

/** A request body that hands out its chunks only when `push` is called. */
function pushStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    stream,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  };
}

/**
 * Streams an upload to the HTTP/2 echo server through `send` and checks that the
 * request starts before the first chunk exists and that each chunk arrives as it
 * is produced (nothing waits for, or buffers, the whole body).
 */
async function streamingUpload(
  send: (url: string, body: ReadableStream<Uint8Array>) => Promise<Response>
): Promise<void> {
  const origin = await commands.h2Origin();
  if (!origin) return void console.warn('openssl is missing: streaming upload not checked');
  const id = nextStreamId();
  const progress = () =>
    fetch(`${origin}/progress?id=${id}`).then((response) => (response.ok ? response.text() : null));
  const upload = pushStream();
  const pending = send(`${origin}/echo?id=${id}`, upload.stream);
  await expect.poll(progress, { timeout: 5000 }).toBe('');
  upload.push('part 1, ');
  await expect.poll(progress, { timeout: 5000 }).toBe('part 1, ');
  upload.push('part 2');
  upload.close();
  const response = await pending;
  expect(await response.json()).toMatchObject({ body: 'part 1, part 2' });
}

/** Reads one chunk from a reader with a deadline, so a held-back body fails the test instead of hanging. */
async function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number
): Promise<string> {
  const result = await Promise.race([
    reader.read(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`no chunk within ${ms}ms`)), ms)
    ),
  ]);
  return result.done ? '' : new TextDecoder().decode(result.value);
}

describe('DevInspector: fetch', () => {
  test('records a real request and leaves the response body to the app', async () => {
    const devtools = inspector();
    const response = await fetch('/__test/echo?q=1', { method: 'post', body: 'hello' });
    expect(response.bodyUsed).toBe(false);
    expect(await response.json()).toEqual({
      method: 'POST',
      body: 'hello',
      contentType: 'text/plain;charset=UTF-8',
    });
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ type: 'fetch', method: 'POST', status: 200 });
    expect(entry!.url).toBe('/__test/echo?q=1');
    expect(entry!.duration).toBeGreaterThanOrEqual(0);
  });

  test('a Request object keeps its method, URL and body', async () => {
    const devtools = inspector();
    const request = new Request('/__test/echo', { method: 'PUT', body: 'from a Request' });
    const response = await fetch(request);
    expect(await response.json()).toMatchObject({ method: 'PUT', body: 'from a Request' });
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ method: 'PUT', status: 200 });
    expect(entry!.url).toBe(new URL('/__test/echo', location.href).href);
  });

  test('a detached fetch keeps working; a wrong receiver throws the native error', async () => {
    const nativeError = (await Promise.resolve()
      .then(() => window.fetch.call({}, '/__test/status?code=200'))
      .catch((error: unknown) => error)) as Error;
    const devtools = inspector();
    const { fetch: detached } = window;
    expect((await detached('/__test/status?code=200')).status).toBe(200);
    const wrapped = await Promise.resolve()
      .then(() => window.fetch.call({}, '/__test/status?code=200'))
      .catch((error: unknown) => error as Error);
    expect(wrapped).toBeInstanceOf(TypeError);
    expect((wrapped as Error).message).toBe(nativeError.message);
    expect((await settled(devtools, 2)).map((entry) => entry.status)).toEqual(['error', 200]);
  });

  test('HTTP error statuses are responses, network failures are errors', async () => {
    const devtools = inspector();
    expect((await fetch('/__test/status?code=404')).status).toBe(404);
    expect((await settled(devtools))[0]).toMatchObject({ status: 404 });

    // Nothing listens on port 1: the browser rejects with its own TypeError.
    const failure = await fetch('http://127.0.0.1:1/').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TypeError);
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ status: 'error', error: (failure as TypeError).message });
  });

  test('an aborted fetch rejects with the AbortError and is recorded as an error', async () => {
    const devtools = inspector();
    const controller = new AbortController();
    const pending = fetch('/__test/slow?ms=2000', { signal: controller.signal });
    controller.abort();
    const failure = await pending.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DOMException);
    expect((failure as DOMException).name).toBe('AbortError');
    expect((await settled(devtools))[0]).toMatchObject({ status: 'error' });
  });

  test('the response is handed over before its body has finished (streaming download)', async () => {
    const devtools = inspector();
    const id = nextStreamId();
    const response = await fetch(`/__test/stream?id=${id}`);
    const reader = response.body!.getReader();
    expect(await readWithin(reader, 5000)).toBe('first chunk\n');
    expect((await settled(devtools))[0]).toMatchObject({ status: 200 });
    await fetch(`/__test/release?id=${id}`);
    let rest = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toBe('last chunk\n');
  });

  test('a streaming upload (duplex: half) is sent as it is produced', async () => {
    const devtools = inspector();
    await streamingUpload((url, body) =>
      fetch(url, { method: 'POST', body, duplex: 'half' } as RequestInit)
    );
    const uploads = devtools.getEntries('network').filter((entry) => entry.url.includes('/echo'));
    expect(uploads).toMatchObject([{ method: 'POST', status: 200 }]);
  });
});

describe('DevInspector: XMLHttpRequest', () => {
  function send(xhr: XMLHttpRequest, body?: XMLHttpRequestBodyInit): Promise<string> {
    return new Promise((resolve) => {
      xhr.addEventListener('loadend', (event) => resolve(event.type));
      xhr.send(body);
    });
  }

  test('records a completed request and keeps the response readable', async () => {
    const devtools = inspector();
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/__test/echo');
    xhr.setRequestHeader('content-type', 'application/json');
    await send(xhr, '{"a":1}');
    expect(xhr.status).toBe(200);
    expect(JSON.parse(xhr.responseText)).toMatchObject({ method: 'POST', body: '{"a":1}' });
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ type: 'xhr', method: 'POST', url: '/__test/echo', status: 200 });
    expect(xhr instanceof XMLHttpRequest).toBe(true);
    expect(XMLHttpRequest.DONE).toBe(4);
  });

  test('abort() is recorded as "Request aborted" and fires the real events', async () => {
    const devtools = inspector();
    const xhr = new XMLHttpRequest();
    const events: string[] = [];
    for (const type of ['abort', 'error', 'load', 'loadend'])
      xhr.addEventListener(type, () => events.push(type));
    xhr.open('GET', '/__test/slow?ms=2000');
    xhr.send();
    xhr.abort();
    expect(events).toEqual(['abort', 'loadend']);
    expect(xhr.readyState).toBe(XMLHttpRequest.UNSENT);
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ status: 'error', error: 'Request aborted' });
  });

  test('open() on a request in flight ends it as aborted; the reused object reports its next request', async () => {
    const devtools = inspector();
    const xhr = new XMLHttpRequest();
    const events: string[] = [];
    xhr.addEventListener('abort', () => events.push('abort'));
    xhr.open('GET', '/__test/slow?ms=2000');
    xhr.send();
    // The real open() terminates the request without abort/loadend events.
    xhr.open('GET', '/__test/status?code=201');
    expect(events).toEqual([]);
    expect(latest(devtools)).toMatchObject({ status: 'error', error: 'Request aborted' });
    await send(xhr);
    expect(xhr.status).toBe(201);
    const [second, first] = await settled(devtools, 2);
    expect(second).toMatchObject({ url: '/__test/status?code=201', status: 201 });
    expect(first).toMatchObject({ url: '/__test/slow?ms=2000', error: 'Request aborted' });
  });

  test('synchronous errors from the real methods reach the caller unchanged', async () => {
    const devtools = inspector();
    const xhr = new XMLHttpRequest();
    // send() before open(): InvalidStateError, nothing recorded.
    expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'InvalidStateError' }));
    // An invalid method: SyntaxError from the real open().
    expect(() => xhr.open('GET POST', '/')).toThrow(
      expect.objectContaining({ name: 'SyntaxError' })
    );
    expect(devtools.getEntries('network')).toEqual([]);

    // A second send() while in flight: InvalidStateError; the request in flight keeps its result.
    xhr.open('GET', '/__test/slow?ms=100');
    const done = new Promise((resolve) => xhr.addEventListener('loadend', resolve));
    xhr.send();
    expect(() => xhr.send()).toThrow(expect.objectContaining({ name: 'InvalidStateError' }));
    await done;
    const [failed, real] = await settled(devtools, 2);
    expect(failed).toMatchObject({ status: 'error' });
    expect(failed!.error).toMatch(/InvalidStateError|state/i);
    expect(real).toMatchObject({ status: 200 });
  });

  test('a synchronous request works, and its network error is thrown and recorded', async () => {
    const devtools = inspector();
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/__test/status?code=202', false);
    xhr.send();
    expect(xhr.status).toBe(202);
    expect(latest(devtools)).toMatchObject({ status: 202 });

    const failing = new XMLHttpRequest();
    failing.open('GET', 'http://127.0.0.1:1/', false);
    let thrown: unknown;
    try {
      failing.send();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DOMException);
    expect((thrown as DOMException).name).toBe('NetworkError');
    const [entry] = await settled(devtools);
    expect(entry).toMatchObject({ url: 'http://127.0.0.1:1/', status: 'error' });
  });
});

describe('OriginalDevInspector (legacy): fetch, XMLHttpRequest and WebSocket', () => {
  test('the app still reads the whole response body while the inspector previews a clone', async () => {
    const devtools = await legacyInspector();
    const responses: { body: unknown }[] = [];
    devtools.on('network:response', (response: { body: unknown }) => responses.push(response));
    // Larger than the 64 KiB preview cap.
    const response = await fetch('/__test/text?size=100000');
    const text = await response.text();
    expect(text).toHaveLength(100000);
    await expect.poll(() => responses.length).toBe(1);
    expect(String(responses[0]!.body)).toMatch(/\.\.\. \[truncated\]$/);

    const json = await fetch('/__test/echo', { method: 'POST', body: 'x' });
    expect(await json.json()).toMatchObject({ body: 'x' });
    await expect.poll(() => responses.length).toBe(2);
    expect(responses[1]!.body).toMatchObject({ method: 'POST', body: 'x' });
  });

  test('a streaming response reaches the app before it has finished', async () => {
    await legacyInspector();
    for (const type of ['text/plain', 'text/event-stream', 'application/json']) {
      const id = nextStreamId();
      const response = await fetch(`/__test/stream?id=${id}&type=${encodeURIComponent(type)}`);
      const reader = response.body!.getReader();
      expect(await readWithin(reader, 5000)).toBe('first chunk\n');
      await fetch(`/__test/release?id=${id}`);
      expect(await readWithin(reader, 5000)).toBe('last chunk\n');
      reader.releaseLock();
    }
  });

  test('a streaming Request upload (duplex: half) is sent at once and previewed from a clone', async () => {
    const devtools = await legacyInspector();
    const requests: { url: string; body: unknown }[] = [];
    devtools.on('network:request', (request: { url: string; body: unknown }) =>
      requests.push(request)
    );
    // A previewed content type: the inspector reads a clone of the stream.
    await streamingUpload((url, body) =>
      fetch(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body,
          duplex: 'half',
        } as RequestInit)
      )
    );
    await expect
      .poll(() => requests.find((request) => request.url.includes('/echo'))?.body)
      .toBe('part 1, part 2');
    // A plain init body is passed through as is.
    await streamingUpload((url, body) =>
      fetch(url, { method: 'PUT', body, duplex: 'half' } as RequestInit)
    );
  });

  test('XMLHttpRequest: abort and re-open are reported once each', async () => {
    const devtools = await legacyInspector();
    const errors: string[] = [];
    const responses: number[] = [];
    devtools.on('network:error', (error: { message: string }) => errors.push(error.message));
    devtools.on('network:response', (response: { status: number }) =>
      responses.push(response.status)
    );
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/__test/slow?ms=2000');
    xhr.send();
    xhr.abort();
    xhr.open('GET', '/__test/slow?ms=2000');
    xhr.send();
    xhr.open('GET', '/__test/status?code=203');
    await new Promise((resolve) => {
      xhr.addEventListener('loadend', resolve);
      xhr.send();
    });
    expect(xhr.status).toBe(203);
    await expect.poll(() => responses).toEqual([203]);
    expect(errors).toEqual(['Request aborted', 'Request aborted']);
  });

  test('XMLHttpRequest: open() with async undefined stays synchronous, as natively', async () => {
    const readyStateAfterSend = () => {
      const xhr = new XMLHttpRequest();
      (xhr.open as (...args: unknown[]) => void)('GET', '/__test/status?code=200', undefined);
      xhr.send();
      return xhr.readyState;
    };
    expect(readyStateAfterSend()).toBe(XMLHttpRequest.DONE);
    await legacyInspector();
    expect(readyStateAfterSend()).toBe(XMLHttpRequest.DONE);
    inspector();
    expect(readyStateAfterSend()).toBe(XMLHttpRequest.DONE);
  });

  test('WebSocket: messages both ways are recorded against a real echo server', async () => {
    const url = await commands.wsEchoUrl();
    const devtools = await legacyInspector();
    const messages: { type: string; data: unknown }[] = [];
    const statuses: string[] = [];
    devtools.on('network:websocket:message', (message: { type: string; data: unknown }) =>
      messages.push({ type: message.type, data: message.data })
    );
    devtools.on('network:websocket:status', (status: { status: string }) =>
      statuses.push(status.status)
    );

    const socket = new WebSocket(url);
    expect(socket).toBeInstanceOf(WebSocket);
    expect(WebSocket.OPEN).toBe(1);
    const received: unknown[] = [];
    socket.addEventListener('message', (event) => received.push(event.data));
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve);
      socket.addEventListener('error', reject);
    });
    socket.send('{"hello":"world"}');
    socket.send('plain text');
    await expect.poll(() => received.length).toBe(2);
    expect(received).toEqual(['{"hello":"world"}', 'plain text']);

    const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener('close', resolve));
    socket.close(1000, 'done');
    expect((await closed).code).toBe(1000);
    expect(messages).toEqual([
      { type: 'sent', data: { hello: 'world' } },
      { type: 'sent', data: 'plain text' },
      { type: 'received', data: { hello: 'world' } },
      { type: 'received', data: 'plain text' },
    ]);
    expect(statuses).toEqual(['open', 'closing', 'closed']);
  });

  test('WebSocket subclasses keep their own prototype and still talk to the server', async () => {
    const url = await commands.wsEchoUrl();
    await legacyInspector();
    class JsonSocket extends WebSocket {
      sendJson(value: unknown) {
        this.send(JSON.stringify(value));
      }
    }
    const socket = new JsonSocket(url);
    expect(socket).toBeInstanceOf(JsonSocket);
    expect(socket).toBeInstanceOf(WebSocket);
    await new Promise((resolve) => socket.addEventListener('open', resolve));
    const echoed = new Promise<MessageEvent>((resolve) =>
      socket.addEventListener('message', resolve)
    );
    socket.sendJson({ n: 1 });
    expect((await echoed).data).toBe('{"n":1}');
    socket.close();
  });
});
