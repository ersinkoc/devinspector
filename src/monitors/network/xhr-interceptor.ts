import { restorePatch } from '../../core/patches';
import { generateId } from '../../core/utils';
import { type NetworkRequest, type NetworkResponse, type NetworkError } from './fetch-interceptor';

type XHREventHandler = {
  onRequest?: (request: NetworkRequest) => void;
  onResponse?: (response: NetworkResponse) => void;
  onError?: (error: NetworkError) => void;
  onProgress?: (progress: { id: string; loaded: number; total: number }) => void;
};

interface ExtendedXMLHttpRequest extends XMLHttpRequest {
  _devinspectorId?: string;
  _devinspectorStartTime?: number;
  _devinspectorMethod?: string;
  _devinspectorUrl?: string;
  _devinspectorRequestHeaders?: Record<string, string>;
  _devinspectorRequestBody?: any;
  /** Set while a tracked request is in flight: reports it as aborted and detaches its listeners. */
  _devinspectorCancel?: () => void;
}

export class XHRInterceptor {
  private originalOpen: typeof XMLHttpRequest.prototype.open;
  private originalSend: typeof XMLHttpRequest.prototype.send;
  private originalSetRequestHeader: typeof XMLHttpRequest.prototype.setRequestHeader;
  private handlers: XHREventHandler;
  private installed: { open: unknown; send: unknown; setRequestHeader: unknown } | null = null;

  constructor(handlers: XHREventHandler = {}) {
    this.handlers = handlers;
    this.originalOpen = XMLHttpRequest.prototype.open;
    this.originalSend = XMLHttpRequest.prototype.send;
    this.originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  }

  install(): void {
    if (this.installed || typeof XMLHttpRequest === 'undefined') return;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;

    XMLHttpRequest.prototype.open = function (
      this: ExtendedXMLHttpRequest,
      ...args: [method: string, url: string | URL, ...rest: unknown[]]
    ): void {
      // The arguments go through as given: an explicit `async: undefined` means a
      // synchronous request, and the native open() distinguishes 2 from 3+ arguments.
      const result = self.originalOpen.apply(this, args as any);
      const [method, url] = args;
      // open() on a request in flight cancels it without abort/loadend events.
      this._devinspectorCancel?.();
      this._devinspectorId = generateId();
      this._devinspectorMethod = method;
      this._devinspectorUrl = url.toString();
      this._devinspectorRequestHeaders = {};
      return result;
    };

    XMLHttpRequest.prototype.setRequestHeader = function (
      this: ExtendedXMLHttpRequest,
      name: string,
      value: string
    ): void {
      if (this._devinspectorRequestHeaders) {
        this._devinspectorRequestHeaders[name] = value;
      }

      return self.originalSetRequestHeader.apply(this, [name, value]);
    };

    XMLHttpRequest.prototype.send = function (
      this: ExtendedXMLHttpRequest,
      body?: Document | XMLHttpRequestBodyInit | null
    ): void {
      // Uninstalled but still wrapped by someone else, or a second send() on a request
      // in flight (the native send() throws): pass straight through.
      if (!self.installed || this._devinspectorCancel)
        return self.originalSend.apply(this, [body] as any);
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const xhr = this;
      const id = this._devinspectorId!;
      const startTime = performance.now();
      this._devinspectorStartTime = startTime;
      this._devinspectorRequestBody = self.sanitizeBody(body);

      const request: NetworkRequest = {
        id,
        method: this._devinspectorMethod!,
        url: this._devinspectorUrl!,
        headers: this._devinspectorRequestHeaders || {},
        body: this._devinspectorRequestBody,
        timestamp: Date.now(),
        type: 'xhr',
      };

      self.handlers.onRequest?.(request);

      // Listeners belong to this one request and are removed when it ends, so a
      // reused XHR reports every response once.
      const listeners: [EventTarget, string, (event: any) => void][] = [];
      const listen = (target: EventTarget, type: string, handler: (event: any) => void) => {
        target.addEventListener(type, handler);
        listeners.push([target, type, handler]);
      };
      let ended = false;
      const detach = () => {
        ended = true;
        for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
        listeners.length = 0;
        if (xhr._devinspectorCancel === cancel) xhr._devinspectorCancel = undefined;
      };
      const fail = (message: string) => {
        self.handlers.onError?.({ id, message, timestamp: Date.now() });
      };
      const cancel = () => {
        detach();
        fail('Request aborted');
      };

      const onProgress = (event: ProgressEvent) => {
        if (event.lengthComputable) {
          self.handlers.onProgress?.({ id, loaded: event.loaded, total: event.total });
        }
      };
      if (self.handlers.onProgress) {
        // Track upload and download progress
        if (this.upload) listen(this.upload, 'progress', onProgress);
        listen(this, 'progress', onProgress);
      }

      listen(this, 'load', () => {
        const duration = performance.now() - startTime;

        const responseHeaders = self.parseResponseHeaders(xhr.getAllResponseHeaders());
        const responseBody = self.extractResponseBody(xhr);
        const size = self.calculateSize(responseBody, responseHeaders);

        const response: NetworkResponse = {
          id,
          status: xhr.status,
          statusText: xhr.statusText,
          headers: responseHeaders,
          body: responseBody,
          size,
          duration,
          timestamp: Date.now(),
          fromCache: duration < 5,
        };

        self.handlers.onResponse?.(response);
      });
      listen(this, 'error', () => fail('Network request failed'));
      listen(this, 'timeout', () => fail(`Request timeout after ${xhr.timeout}ms`));
      listen(this, 'abort', () => fail('Request aborted'));
      listen(this, 'loadend', detach);
      this._devinspectorCancel = cancel;

      try {
        return self.originalSend.apply(this, [body] as any);
      } catch (error) {
        // No request was started (e.g. a synchronous network error), unless its
        // events were already dispatched and reported.
        if (!ended) {
          detach();
          fail(error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
    };

    this.installed = {
      open: XMLHttpRequest.prototype.open,
      send: XMLHttpRequest.prototype.send,
      setRequestHeader: XMLHttpRequest.prototype.setRequestHeader,
    };
  }

  uninstall(): void {
    if (!this.installed) return;
    const proto = XMLHttpRequest.prototype;
    // Only restore methods that nobody has wrapped since we installed ours.
    restorePatch(proto, 'open', this.installed.open, this.originalOpen);
    restorePatch(proto, 'send', this.installed.send, this.originalSend);
    restorePatch(
      proto,
      'setRequestHeader',
      this.installed.setRequestHeader,
      this.originalSetRequestHeader
    );
    this.installed = null;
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

    if (body instanceof Document) {
      return '[Document]';
    }

    return body;
  }

  private parseResponseHeaders(headersString: string): Record<string, string> {
    const headers: Record<string, string> = {};

    if (!headersString) return headers;

    const lines = headersString.trim().split(/[\r\n]+/);
    lines.forEach((line) => {
      const parts = line.split(': ');
      const key = parts.shift();
      if (key) {
        headers[key] = parts.join(': ');
      }
    });

    return headers;
  }

  private extractResponseBody(xhr: XMLHttpRequest): any {
    try {
      const contentType = xhr.getResponseHeader('content-type') || '';

      if (xhr.responseType === 'json' && xhr.response) {
        return xhr.response;
      }

      if (xhr.responseType === 'arraybuffer' && xhr.response) {
        return `[ArrayBuffer: ${xhr.response.byteLength} bytes]`;
      }

      if (xhr.responseType === 'blob' && xhr.response) {
        return `[Blob: ${xhr.response.size} bytes, type: ${xhr.response.type}]`;
      }

      if (xhr.responseType === 'document') {
        return '[Document]';
      }

      if (xhr.responseText) {
        if (contentType.includes('application/json')) {
          try {
            return JSON.parse(xhr.responseText);
          } catch {
            return xhr.responseText;
          }
        }
        return xhr.responseText.length > 10000
          ? xhr.responseText.substring(0, 10000) + '...'
          : xhr.responseText;
      }

      return null;
    } catch (error) {
      return '[Unable to read response]';
    }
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
}
