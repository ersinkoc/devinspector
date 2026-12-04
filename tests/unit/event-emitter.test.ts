import { EventEmitter } from '../../src/core/event-emitter';

describe('EventEmitter', () => {
  let emitter: EventEmitter<{
    test: string;
    data: { value: number };
    error: Error;
  }>;

  beforeEach(() => {
    emitter = new EventEmitter();
  });

  describe('on', () => {
    it('should add event listener', () => {
      const listener = vi.fn();
      emitter.on('test', listener);

      emitter.emit('test', 'hello');
      expect(listener).toHaveBeenCalledWith('hello');
    });

    it('should return unsubscribe function', () => {
      const listener = vi.fn();
      const unsubscribe = emitter.on('test', listener);

      emitter.emit('test', 'hello');
      expect(listener).toHaveBeenCalledTimes(1);

      unsubscribe();
      emitter.emit('test', 'world');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('should support multiple listeners', () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();

      emitter.on('test', listener1);
      emitter.on('test', listener2);

      emitter.emit('test', 'hello');

      expect(listener1).toHaveBeenCalledWith('hello');
      expect(listener2).toHaveBeenCalledWith('hello');
    });
  });

  describe('once', () => {
    it('should call listener only once', () => {
      const listener = vi.fn();
      emitter.once('test', listener);

      emitter.emit('test', 'first');
      emitter.emit('test', 'second');

      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith('first');
    });
  });

  describe('emit', () => {
    it('should return true if listeners exist', () => {
      emitter.on('test', () => {});
      expect(emitter.emit('test', 'hello')).toBe(true);
    });

    it('should return false if no listeners', () => {
      expect(emitter.emit('test', 'hello')).toBe(false);
    });

    it('should catch listener errors', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      emitter.on('test', () => {
        throw new Error('Listener error');
      });

      emitter.emit('test', 'hello');

      expect(consoleError).toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it('reports the rejection of an async listener (on and once)', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const error = new Error('async listener');
      const onceError = new Error('async once listener');
      emitter.on('test', async () => {
        throw error;
      });
      emitter.once('data', async () => {
        throw onceError;
      });

      emitter.emit('test', 'hello');
      emitter.emit('data', { value: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(consoleError.mock.calls).toEqual([
        ['[DevInspector] Error in event listener for "test":', error],
        ['[DevInspector] Error in event listener for "data":', onceError],
      ]);
      consoleError.mockRestore();
    });

    it('captureRejections forwards sync and async listener errors to "error"', async () => {
      const capturing = new EventEmitter<{ test: string; error: unknown }>({
        captureRejections: true,
      });
      const received: unknown[] = [];
      const sync = new Error('sync');
      const async = new Error('async');
      capturing.on('error', (error) => received.push(error));
      capturing.on('test', () => {
        throw sync;
      });
      capturing.on('test', async () => {
        throw async;
      });

      capturing.emit('test', 'x');
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(received).toEqual([sync, async]);
    });

    it('captureRejections never feeds an "error" listener failure back into "error"', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const capturing = new EventEmitter<{ test: string; error: unknown }>({
        captureRejections: true,
      });
      const errorListener = vi.fn(() => {
        throw new Error('error listener failed');
      });
      capturing.on('error', errorListener);
      capturing.on('test', () => {
        throw new Error('test listener failed');
      });

      expect(capturing.emit('test', 'x')).toBe(true);
      expect(errorListener).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledTimes(1);
      consoleError.mockRestore();
    });

    it('captureRejections without an "error" listener still reports the error', () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const capturing = new EventEmitter<{ test: string }>({ captureRejections: true });
      const error = new Error('nobody listens to error');
      capturing.on('test', () => {
        throw error;
      });

      capturing.emit('test', 'x');

      expect(consoleError).toHaveBeenCalledWith(
        '[DevInspector] Error in event listener for "test":',
        error
      );
      consoleError.mockRestore();
    });
  });

  describe('off', () => {
    it('should remove specific listener', () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();

      emitter.on('test', listener1);
      emitter.on('test', listener2);

      emitter.off('test', listener1);
      emitter.emit('test', 'hello');

      expect(listener1).not.toHaveBeenCalled();
      expect(listener2).toHaveBeenCalledWith('hello');
    });

    it('should remove all listeners if no specific listener provided', () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();

      emitter.on('test', listener1);
      emitter.on('test', listener2);

      emitter.off('test');
      emitter.emit('test', 'hello');

      expect(listener1).not.toHaveBeenCalled();
      expect(listener2).not.toHaveBeenCalled();
    });
  });

  describe('removeAllListeners', () => {
    it('should remove all listeners for specific event', () => {
      const listener = vi.fn();
      emitter.on('test', listener);

      emitter.removeAllListeners('test');
      emitter.emit('test', 'hello');

      expect(listener).not.toHaveBeenCalled();
    });

    it('should remove all listeners for all events', () => {
      const listener1 = vi.fn();
      const listener2 = vi.fn();

      emitter.on('test', listener1);
      emitter.on('data', listener2);

      emitter.removeAllListeners();

      emitter.emit('test', 'hello');
      emitter.emit('data', { value: 123 });

      expect(listener1).not.toHaveBeenCalled();
      expect(listener2).not.toHaveBeenCalled();
    });
  });

  describe('listenerCount', () => {
    it('should return number of listeners', () => {
      expect(emitter.listenerCount('test')).toBe(0);

      emitter.on('test', () => {});
      expect(emitter.listenerCount('test')).toBe(1);

      emitter.on('test', () => {});
      expect(emitter.listenerCount('test')).toBe(2);
    });
  });

  describe('eventNames', () => {
    it('should return array of event names', () => {
      expect(emitter.eventNames()).toEqual([]);

      emitter.on('test', () => {});
      emitter.on('data', () => {});

      expect(emitter.eventNames()).toContain('test');
      expect(emitter.eventNames()).toContain('data');
    });
  });

  describe('maxListeners', () => {
    it('should warn when exceeding max listeners', () => {
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const emitterWithLimit = new EventEmitter({ maxListeners: 2 });

      emitterWithLimit.on('test', () => {});
      emitterWithLimit.on('test', () => {});
      // Fixed: Now warns when exceeding (not at) max, so need to add 3rd listener
      emitterWithLimit.on('test', () => {}); // At max (size=2)
      emitterWithLimit.on('test', () => {}); // Exceeds max - should trigger warning

      expect(consoleWarn).toHaveBeenCalled();
      consoleWarn.mockRestore();
    });
  });
});
