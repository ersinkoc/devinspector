import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createSecureServer } from 'node:http2';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Real-browser tests (Chromium through Playwright): what jsdom cannot show, such
// as the real fetch/XMLHttpRequest/WebSocket implementations talking to a real
// server, streaming bodies, trusted keyboard input and HTML parsing of the panel.
// Run with `npm run test:browser` (CI installs Playwright's Chromium). Locally an
// installed Chrome can be used instead of downloading one:
// `PW_CHANNEL=chrome npm run test:browser`.
const channel = process.env.PW_CHANNEL;

/** Streaming responses held open until the test releases them (`/__test/release?id=`). */
const held = new Map<string, () => void>();

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** HTTP endpoints the tests call with the browser's own fetch and XMLHttpRequest. */
async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const query = url.searchParams;
  switch (url.pathname) {
    case '/__test/echo': {
      // Echoes the method and request body back as JSON.
      const body = await readBody(req);
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      res.end(
        JSON.stringify({
          method: req.method,
          body: body.toString('utf8'),
          contentType: req.headers['content-type'] ?? null,
        })
      );
      return;
    }
    case '/__test/text': {
      // `size` characters of text in the given content type.
      const size = Number(query.get('size') ?? 16);
      res.setHeader('content-type', query.get('type') ?? 'text/plain');
      res.setHeader('cache-control', 'no-store');
      res.end('x'.repeat(size));
      return;
    }
    case '/__test/status': {
      res.statusCode = Number(query.get('code') ?? 200);
      res.setHeader('cache-control', 'no-store');
      res.end(`status ${res.statusCode}`);
      return;
    }
    case '/__test/slow': {
      await new Promise((resolve) => setTimeout(resolve, Number(query.get('ms') ?? 200)));
      res.setHeader('cache-control', 'no-store');
      res.end('slow');
      return;
    }
    case '/__test/stream': {
      // Sends the first chunk at once and the rest only after /__test/release?id=.
      const id = query.get('id') ?? '';
      res.setHeader('content-type', query.get('type') ?? 'text/plain');
      res.setHeader('cache-control', 'no-store');
      res.write('first chunk\n');
      await new Promise<void>((resolve) => {
        held.set(id, resolve);
        req.on('close', () => resolve());
      });
      held.delete(id);
      res.end('last chunk\n');
      return;
    }
    case '/__test/release': {
      held.get(query.get('id') ?? '')?.();
      res.end('released');
      return;
    }
    default:
      res.statusCode = 404;
      res.end('not found');
  }
}

const testServer: Plugin = {
  name: 'devinspector-test-endpoints',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/__test/')) return next();
      handle(req, res).catch((error: unknown) => {
        res.statusCode = 500;
        res.end(String(error));
      });
    });
  },
};

// A minimal WebSocket echo server (RFC 6455: text, binary, ping and close frames).
let echoServer: Promise<string> | null = null;

function frame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  const header =
    length < 126
      ? Buffer.from([0x80 | opcode, length])
      : length < 65536
        ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 0xff])
        : (() => {
            const big = Buffer.alloc(10);
            big[0] = 0x80 | opcode;
            big[1] = 127;
            big.writeBigUInt64BE(BigInt(length), 2);
            return big;
          })();
  return Buffer.concat([header, payload]);
}

function serveEcho(socket: Socket): void {
  let buffered = Buffer.alloc(0);
  socket.on('data', (data: Buffer) => {
    buffered = Buffer.concat([buffered, data]);
    for (;;) {
      if (buffered.length < 2) return;
      const opcode = buffered[0]! & 0x0f;
      const masked = (buffered[1]! & 0x80) !== 0;
      let length = buffered[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        length = Number(buffered.readBigUInt64BE(2));
        offset = 10;
      }
      const maskOffset = offset;
      if (masked) offset += 4;
      if (buffered.length < offset + length) return;
      const payload = Buffer.from(buffered.subarray(offset, offset + length));
      if (masked) for (let i = 0; i < length; i++) payload[i]! ^= buffered[maskOffset + (i % 4)]!;
      buffered = buffered.subarray(offset + length);
      if (opcode === 0x8) {
        socket.end(frame(0x8, payload));
        return;
      }
      if (opcode === 0x9) socket.write(frame(0xa, payload));
      else if (opcode === 0x1 || opcode === 0x2) socket.write(frame(opcode, payload));
    }
  });
  socket.on('error', () => socket.destroy());
}

function startEchoServer(): Promise<string> {
  const server: Server = createServer((_req, res) => {
    res.statusCode = 426;
    res.end();
  });
  server.on('upgrade', (req: IncomingMessage, socket: Socket) => {
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') return socket.destroy();
    const accept = createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    serveEcho(socket);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    });
  });
}

// An HTTP/2 echo server: Chromium streams request bodies (`duplex: 'half'`) only
// over HTTP/2, and browsers speak HTTP/2 only over TLS. The certificate is a
// throwaway self-signed one (the browser is started with
// --ignore-certificate-errors); without openssl the streaming tests are skipped.
let h2Server: Promise<string | null> | null = null;

function selfSignedCertificate(): { key: Buffer; cert: Buffer } | null {
  const dir = mkdtempSync(join(tmpdir(), 'devinspector-h2-'));
  try {
    const key = join(dir, 'key.pem');
    const cert = join(dir, 'cert.pem');
    // prettier-ignore
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-subj', '/CN=localhost', '-days', '1', '-keyout', key, '-out', cert,
    ], { stdio: 'ignore' });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Bytes received so far per upload id (`/progress?id=`), to prove a body arrives in pieces. */
const uploads = new Map<string, string>();

function startH2Server(): Promise<string | null> {
  const credentials = selfSignedCertificate();
  if (!credentials) return Promise.resolve(null);
  const server = createSecureServer(credentials, (req, res) => {
    const url = new URL(req.url, 'https://localhost');
    const id = url.searchParams.get('id') ?? '';
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT');
    res.setHeader('access-control-allow-headers', 'content-type');
    res.setHeader('cache-control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (url.pathname === '/progress') {
      // 404 until the upload has started, then the body received so far.
      const received = uploads.get(id);
      res.statusCode = received === undefined ? 404 : 200;
      res.end(received ?? '');
      return;
    }
    // /echo: streams the request body in, answers with what arrived.
    uploads.set(id, '');
    const chunks: string[] = [];
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      chunks.push(chunk);
      uploads.set(id, chunks.join(''));
    });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ method: req.method, body: chunks.join('') }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve(`https://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });
}

export default defineConfig({
  plugins: [testServer],
  test: {
    include: ['tests/browser/**/*.browser.ts'],
    testTimeout: 30000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        // Only for the throwaway certificate of the local HTTP/2 test server.
        launchOptions: { args: ['--ignore-certificate-errors'], ...(channel && { channel }) },
      }),
      viewport: { width: 1024, height: 768 },
      screenshotFailures: false,
      commands: {
        /** URL of a local WebSocket echo server (started on first use). */
        wsEchoUrl() {
          echoServer ??= startEchoServer();
          return echoServer;
        },
        /** Origin of a local HTTP/2 (TLS) echo server, or null when openssl is missing. */
        h2Origin() {
          h2Server ??= startH2Server();
          return h2Server;
        },
      },
      instances: [{ browser: 'chromium' }],
    },
  },
});
