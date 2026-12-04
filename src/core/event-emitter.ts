import { isPromiseLike } from './env';

export type EventListener<T = any> = (data: T) => void;
export type EventUnsubscribe = () => void;

export interface EventEmitterOptions {
  maxListeners?: number;
  captureRejections?: boolean;
}

export class EventEmitter<Events extends Record<string, any> = Record<string, any>> {
  private events: Map<keyof Events, Set<EventListener>> = new Map();
  private maxListeners: number;
  private captureRejections: boolean;

  constructor(options: EventEmitterOptions = {}) {
    this.maxListeners = options.maxListeners ?? 10;
    this.captureRejections = options.captureRejections ?? false;
  }

  on<K extends keyof Events>(event: K, listener: EventListener<Events[K]>): EventUnsubscribe {
    if (!this.events.has(event)) {
      this.events.set(event, new Set());
    }

    const listeners = this.events.get(event)!;

    // Warn when exceeding max listeners (not when equal to max)
    if (listeners.size > this.maxListeners) {
      console.warn(
        `MaxListenersExceededWarning: Possible EventEmitter memory leak detected. ${listeners.size} ${String(event)} listeners added.`
      );
    }

    listeners.add(listener);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.events.delete(event);
      }
    };
  }

  once<K extends keyof Events>(event: K, listener: EventListener<Events[K]>): EventUnsubscribe {
    const wrappedListener = (data: Events[K]) => {
      unsubscribe();
      // Returned so emit() can handle a promise an async listener returns
      return listener(data);
    };

    const unsubscribe = this.on(event, wrappedListener);
    return unsubscribe;
  }

  emit<K extends keyof Events>(
    event: K,
    ...args: Events[K] extends void ? [] : [Events[K]]
  ): boolean {
    const listeners = this.events.get(event);
    if (!listeners || listeners.size === 0) {
      return false;
    }

    const data = args[0];
    listeners.forEach((listener) => {
      try {
        const result: unknown = listener(data);
        if (isPromiseLike(result)) {
          // An async listener's rejection is handled like a synchronous throw
          result.then(undefined, (error: unknown) => this.handleListenerError(event, error));
        }
      } catch (error) {
        this.handleListenerError(event, error);
      }
    });

    return true;
  }

  private handleListenerError(event: keyof Events, error: unknown): void {
    // An 'error' listener that throws is reported, never fed back into 'error' (no recursion)
    if (this.captureRejections && event !== 'error' && this.listenerCount('error') > 0) {
      (this.emit as (event: string, data: unknown) => boolean)('error', error);
    } else {
      this.reportListenerError(event, error);
    }
  }

  /**
   * Reports an error thrown (or a rejection returned) by a listener that is not forwarded to
   * 'error'. Logs it with console.error; subclasses may route it elsewhere.
   */
  protected reportListenerError(event: keyof Events, error: unknown): void {
    console.error(`[DevInspector] Error in event listener for "${String(event)}":`, error);
  }

  off<K extends keyof Events>(event: K, listener?: EventListener<Events[K]>): void {
    if (!listener) {
      this.events.delete(event);
      return;
    }

    const listeners = this.events.get(event);
    if (listeners) {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.events.delete(event);
      }
    }
  }

  removeAllListeners(event?: keyof Events): void {
    if (event) {
      this.events.delete(event);
    } else {
      this.events.clear();
    }
  }

  listenerCount(event: keyof Events): number {
    const listeners = this.events.get(event);
    return listeners ? listeners.size : 0;
  }

  eventNames(): (keyof Events)[] {
    return Array.from(this.events.keys());
  }

  setMaxListeners(n: number): void {
    this.maxListeners = n;
  }

  getMaxListeners(): number {
    return this.maxListeners;
  }
}
