import { restorePatch } from '../../core/patches';
import { generateId } from '../../core/utils';

export interface NetworkRequest {
  id: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: any;
  timestamp: number;
  type: 'fetch' | 'xhr' | 'beacon' | 'websocket';
}

export interface NetworkResponse {
  id: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body?: any;
  size: number;
  duration: number;
  timestamp: number;
  fromCache?: boolean;
}

export interface NetworkError {
  id: string;
  message: string;
  stack?: string;
  timestamp: number;
}

/** Largest request/response body preview kept per entry (bytes). */
const MAX_BODY_PREVIEW = 64 * 1024;

type NetworkEventHandler = {
  onRequest?: (request: NetworkRequest) => void;
  onResponse?: (response: NetworkResponse) => void;
  onError?: (error: NetworkError) => void;
};

export class FetchInterceptor {
  private originalFetch: typeof fetch;
  private handlers: NetworkEventHandler;
  private requestMap: Map<string, NetworkRequest> = new Map();
  private installed: typeof fetch | null = null;

  constructor(handlers: NetworkEventHandler = {}) {
    this.originalFetch = window.fetch;
    this.handlers = handlers;
  }

  install(): void {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    if (this.installed || typeof this.originalFetch !== 'function') return;

    const instrumented = async function (
      this: unknown,
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      // Uninstalled but still wrapped by someone else: pass straight through.
      if (self.installed !== instrumented)
        return self.originalFetch.apply(this ?? window, [input, init]);
      const id = generateId();
      const startTime = performance.now();

      let url: string;
      let method: string;
      let headers: Record<string, string> = {};
      let body: any;
      let bodyPreview: Promise<any> | undefined;
      let stopPreview!: () => void;
      const previewStopped = new Promise<void>((resolve) => (stopPreview = resolve));

      if (typeof Request !== 'undefined' && input instanceof Request) {
        url = input.url;
        method = input.method;
        input.headers.forEach((value, key) => {
          headers[key] = value;
        });
        // The clone is taken synchronously (before the real fetch reads the body);
        // the preview is read from it in the background, so the real fetch starts
        // at once even for a streaming upload whose next chunk is not ready yet.
        bodyPreview = self.extractBody(input, previewStopped);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-base-to-string -- a URL object here
        url = input.toString();
        method = init?.method || 'GET';

        if (init?.headers) {
          if (init.headers instanceof Headers) {
            init.headers.forEach((value, key) => {
              headers[key] = value;
            });
          } else if (Array.isArray(init.headers)) {
            init.headers.forEach(([key, value]) => {
              headers[key] = value;
            });
          } else {
            headers = init.headers;
          }
        }

        body = init?.body;
      }

      let pending: Promise<Response>;
      try {
        pending = Promise.resolve(self.originalFetch.apply(this ?? window, [input, init]));
      } catch (error) {
        pending = Promise.reject(error);
      }

      // onRequest fires once the body preview is ready; response and error reports
      // are queued behind it so handlers always see the request first.
      const requestReported = (async () => {
        if (bodyPreview) body = await bodyPreview;
        const request: NetworkRequest = {
          id,
          method,
          url,
          headers,
          body: self.sanitizeBody(body),
          timestamp: Date.now(),
          type: 'fetch',
        };
        self.requestMap.set(id, request);
        self.handlers.onRequest?.(request);
      })().catch(() => undefined);

      let response: Response;
      try {
        response = await pending;
      } catch (error: any) {
        // The body will not be sent any more: stop reading its preview.
        stopPreview();
        void requestReported.then(() => {
          const networkError: NetworkError = {
            id,
            message: error?.message || 'Network request failed',
            stack: error?.stack,
            timestamp: Date.now(),
          };
          try {
            self.handlers.onError?.(networkError);
          } catch {
            // A failing handler must not replace the page's own error.
          }
          self.requestMap.delete(id);
        });

        throw error;
      }

      // Hand the response to the caller right away. The body preview is read from
      // a clone in the background (capped), so streaming responses (SSE, long
      // polling, large downloads) are never held back by the inspector.
      const duration = performance.now() - startTime;
      void self.reportResponse(id, response, duration, requestReported);
      return response;
    } as typeof fetch;
    this.installed = instrumented;
    window.fetch = instrumented;
  }

  private async reportResponse(
    id: string,
    response: Response,
    duration: number,
    after: Promise<void>
  ): Promise<void> {
    try {
      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });

      let responseBody: any;
      try {
        responseBody = response.bodyUsed
          ? '[Body already read]'
          : await this.extractResponseBody(response.clone());
      } catch {
        responseBody = '[Unable to read response]';
      }

      await after;
      this.handlers.onResponse?.({
        id,
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
        body: responseBody,
        size: this.calculateSize(responseBody, responseHeaders),
        duration,
        timestamp: Date.now(),
        fromCache: this.isFromCache(response, duration),
      });
    } catch {
      // A failing handler must not surface as an unhandled rejection in the page.
    } finally {
      this.requestMap.delete(id);
    }
  }

  uninstall(): void {
    if (this.installed) restorePatch(window, 'fetch', this.installed, this.originalFetch);
    this.installed = null;
    this.requestMap.clear();
  }

  /**
   * Previews a Request body. Everything up to the clone runs synchronously, so
   * call it before the real fetch takes the body. Only previewable bodies are
   * cloned (an unread clone would buffer the whole upload).
   */
  private async extractBody(request: Request, stop: Promise<void>): Promise<any> {
    try {
      if (request.bodyUsed) {
        return '[Body already read]';
      }
      if (!request.body) {
        return undefined;
      }

      const contentType = request.headers.get('content-type') || '';
      const asJson = contentType.includes('application/json');
      if (
        asJson ||
        contentType.includes('text/') ||
        contentType.includes('application/x-www-form-urlencoded')
      ) {
        return await this.readPreview(request.clone(), asJson, stop);
      }
      if (contentType.includes('multipart/form-data')) {
        return '[FormData]';
      }

      return '[Binary data]';
    } catch (error) {
      return '[Unable to read body]';
    }
  }

  /** Reads at most MAX_BODY_PREVIEW bytes from a cloned body, then cancels the clone. */
  private async readCapped(
    body: Response | Request,
    stop?: Promise<void>
  ): Promise<{ text: string; truncated: boolean }> {
    const stream = body.body;
    if (!stream || typeof stream.getReader !== 'function') {
      const text = await body.text();
      return text.length > MAX_BODY_PREVIEW
        ? { text: text.slice(0, MAX_BODY_PREVIEW), truncated: true }
        : { text, truncated: false };
    }
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let received = 0;
    try {
      for (;;) {
        const next = await (stop
          ? Promise.race([reader.read(), stop.then(() => null)])
          : reader.read());
        if (!next) return { text: text + decoder.decode(), truncated: true };
        const { done, value } = next;
        if (done) return { text: text + decoder.decode(), truncated: false };
        received += value.byteLength;
        text += decoder.decode(value, { stream: true });
        if (received >= MAX_BODY_PREVIEW)
          return { text: text.slice(0, MAX_BODY_PREVIEW), truncated: true };
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
  }

  private async readPreview(
    body: Response | Request,
    asJson: boolean,
    stop?: Promise<void>
  ): Promise<any> {
    const { text, truncated } = await this.readCapped(body, stop);
    if (truncated) return `${text}... [truncated]`;
    if (asJson) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }
    return text;
  }

  private async extractResponseBody(response: Response): Promise<any> {
    try {
      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('text/event-stream')) {
        response.body?.cancel().catch(() => undefined);
        return '[Event stream]';
      }
      if (contentType.includes('application/json')) {
        return await this.readPreview(response, true);
      } else if (contentType.includes('text/')) {
        return await this.readPreview(response, false);
      } else if (contentType.includes('image/')) {
        return '[Image data]';
      } else if (contentType.includes('video/')) {
        return '[Video data]';
      } else if (contentType.includes('audio/')) {
        return '[Audio data]';
      }

      const length = response.headers.get('content-length');
      response.body?.cancel().catch(() => undefined);
      return length ? `[Binary data: ${length} bytes]` : '[Binary data]';
    } catch (error) {
      return '[Unable to read response]';
    }
  }

  private sanitizeBody(body: any): any {
    if (!body) return undefined;

    if (typeof body === 'string') {
      return body.length > 10000 ? body.substring(0, 10000) + '...' : body;
    }

    if (body instanceof FormData) {
      const entries: Record<string, any> = {};
      body.forEach((value, key) => {
        if (value instanceof File) {
          entries[key] = `[File: ${value.name}, ${value.size} bytes]`;
        } else {
          entries[key] = value;
        }
      });
      return { type: 'FormData', entries };
    }

    if (body instanceof ArrayBuffer) {
      return `[ArrayBuffer: ${body.byteLength} bytes]`;
    }

    if (body instanceof Blob) {
      return `[Blob: ${body.size} bytes, type: ${body.type}]`;
    }

    if (body instanceof URLSearchParams) {
      return body.toString();
    }

    return body;
  }

  private calculateSize(body: any, headers: Record<string, string>): number {
    const contentLength = headers['content-length'];
    if (contentLength) {
      return parseInt(contentLength, 10);
    }

    if (typeof body === 'string') {
      return new Blob([body]).size;
    }

    if (body && typeof body === 'object') {
      try {
        return new Blob([JSON.stringify(body)]).size;
      } catch {
        return 0;
      }
    }

    return 0;
  }

  private isFromCache(response: Response, duration: number): boolean {
    // Heuristic: very fast responses (< 5ms) are likely from cache
    if (duration < 5) return true;

    // Check cache headers
    const cacheControl = response.headers.get('cache-control');
    const etag = response.headers.get('etag');
    const lastModified = response.headers.get('last-modified');

    return !!(cacheControl || etag || lastModified);
  }
}
