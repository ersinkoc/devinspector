import { restorePatch } from '../../core/patches';
import { generateId, getStackTrace, safeStringify } from '../../core/utils';

export type ConsoleLevel =
  | 'log'
  | 'info'
  | 'warn'
  | 'error'
  | 'debug'
  | 'trace'
  | 'table'
  | 'group'
  | 'groupCollapsed'
  | 'groupEnd'
  | 'clear'
  | 'count'
  | 'countReset'
  | 'time'
  | 'timeEnd'
  | 'timeLog'
  | 'assert'
  | 'dir'
  | 'dirxml'
  | 'profile'
  | 'profileEnd';

export interface ConsoleEntry {
  id: string;
  level: ConsoleLevel;
  args: any[];
  formattedArgs: any[];
  timestamp: number;
  stack?: string[];
  groupLevel: number;
  source?: {
    file?: string;
    line?: number;
    column?: number;
  };
}

export interface ConsoleEventHandler {
  onLog?: (entry: ConsoleEntry) => void;
  onClear?: () => void;
}

export class ConsoleInterceptor {
  private originalMethods: Map<ConsoleLevel, (...args: any[]) => void> = new Map();
  private handlers: ConsoleEventHandler;
  private groupLevel: number = 0;
  private counters: Map<string, number> = new Map();
  private timers: Map<string, number> = new Map();
  private captureStackTraces: boolean;
  private wrappers: Map<ConsoleLevel, (...args: any[]) => void> = new Map();
  private handling = false;

  constructor(handlers: ConsoleEventHandler = {}, captureStackTraces: boolean = true) {
    this.handlers = handlers;
    this.captureStackTraces = captureStackTraces;
  }

  install(): void {
    const methods: ConsoleLevel[] = [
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
    ];

    if (this.originalMethods.size > 0) return;
    methods.forEach((method) => {
      if (typeof (console as any)[method] !== 'function') return;
      this.originalMethods.set(method, (console as any)[method]);
      this.interceptMethod(method);
    });
  }

  uninstall(): void {
    this.originalMethods.forEach((original, method) => {
      // Leave methods alone that someone else has wrapped since; ours pass through once uninstalled.
      restorePatch(console, method, this.wrappers.get(method), original);
    });
    this.originalMethods.clear();
    this.wrappers.clear();
    this.counters.clear();
    this.timers.clear();
    this.groupLevel = 0;
  }

  private interceptMethod(method: ConsoleLevel): void {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    const original = this.originalMethods.get(method)!;

    const wrapper = function (...args: any[]) {
      // Call original method first
      const result = original.apply(console, args);

      // Uninstalled (but still wrapped by someone else), or logging from inside one
      // of our own handlers: pass through without capturing, which also prevents
      // infinite recursion when a 'console:log' listener logs.
      if (self.handling || !self.wrappers.has(method)) return result;
      self.handling = true;
      try {
        self.capture(method, args);
      } finally {
        self.handling = false;
      }
      return result;
    };
    this.wrappers.set(method, wrapper);
    (console as any)[method] = wrapper;
  }

  private capture(method: ConsoleLevel, args: any[]): void {
    // Handle special methods
    switch (method) {
      case 'clear':
        this.handlers.onClear?.();
        return;

      case 'group':
      case 'groupCollapsed':
        this.groupLevel++;
        break;

      case 'groupEnd':
        this.groupLevel = Math.max(0, this.groupLevel - 1);
        break;

      case 'count':
        this.handleCount(args[0]);
        return;

      case 'countReset':
        this.counters.delete(args[0] || 'default');
        return;

      case 'time':
        this.timers.set(args[0] || 'default', performance.now());
        return;

      case 'timeEnd':
        this.handleTimeEnd(args[0], 'timeEnd');
        return;

      case 'timeLog':
        this.handleTimeEnd(args[0], 'timeLog');
        break;

      case 'assert':
        if (args[0]) return; // Don't log if assertion passes
        args = args.slice(1); // Remove condition
        break;
    }

    // Create log entry
    const entry: ConsoleEntry = {
      id: generateId(),
      level: method,
      args: args,
      formattedArgs: this.formatArgs(args),
      timestamp: Date.now(),
      groupLevel: this.groupLevel,
    };

    // Capture stack trace if enabled
    if (
      this.captureStackTraces &&
      (method === 'error' || method === 'warn' || method === 'trace')
    ) {
      // Drop the getStackTrace, capture and console wrapper frames so the first frame is the caller.
      const stack = getStackTrace().slice(3);
      entry.stack = stack;
      entry.source = this.extractSourceFromStack(stack[0]);
    }

    this.handlers.onLog?.(entry);
  }

  private handleCount(label?: string): void {
    const key = label || 'default';
    const count = (this.counters.get(key) || 0) + 1;
    this.counters.set(key, count);

    const entry: ConsoleEntry = {
      id: generateId(),
      level: 'log',
      args: [`${key}: ${count}`],
      formattedArgs: [`${key}: ${count}`],
      timestamp: Date.now(),
      groupLevel: this.groupLevel,
    };

    this.handlers.onLog?.(entry);
  }

  private handleTimeEnd(label: string | undefined, method: 'timeEnd' | 'timeLog'): void {
    const key = label || 'default';
    const startTime = this.timers.get(key);

    if (startTime === undefined) {
      const entry: ConsoleEntry = {
        id: generateId(),
        level: 'warn',
        args: [`Timer '${key}' does not exist`],
        formattedArgs: [`Timer '${key}' does not exist`],
        timestamp: Date.now(),
        groupLevel: this.groupLevel,
      };
      this.handlers.onLog?.(entry);
      return;
    }

    const duration = performance.now() - startTime;

    if (method === 'timeEnd') {
      this.timers.delete(key);
    }

    const entry: ConsoleEntry = {
      id: generateId(),
      level: 'log',
      args: [`${key}: ${duration.toFixed(3)}ms`],
      formattedArgs: [`${key}: ${duration.toFixed(3)}ms`],
      timestamp: Date.now(),
      groupLevel: this.groupLevel,
    };

    this.handlers.onLog?.(entry);
  }

  private formatArgs(args: any[]): any[] {
    return args.map((arg) => this.formatValue(arg));
  }

  private formatValue(value: any): any {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';

    const type = typeof value;

    if (type === 'string' || type === 'number' || type === 'boolean') {
      return value;
    }

    if (value instanceof Error) {
      return {
        type: 'error',
        name: value.name,
        message: value.message,
        stack: value.stack,
      };
    }

    if (value instanceof Date) {
      return {
        type: 'date',
        value: value.toISOString(),
      };
    }

    if (value instanceof RegExp) {
      return {
        type: 'regexp',
        value: value.toString(),
      };
    }

    if (typeof value === 'function') {
      return {
        type: 'function',
        name: value.name || '<anonymous>',
        value: value.toString().substring(0, 100),
      };
    }

    if (Array.isArray(value)) {
      return {
        type: 'array',
        length: value.length,
        value: value.slice(0, 100).map((v) => this.formatValue(v)),
      };
    }

    if (type === 'object') {
      try {
        // Check for circular references
        const stringified = safeStringify(value, 2);
        return {
          type: 'object',
          value: JSON.parse(stringified),
        };
      } catch (error) {
        return {
          type: 'object',
          value: '[Complex Object]',
        };
      }
    }

    return String(value);
  }

  private extractSourceFromStack(stackFrame?: string): ConsoleEntry['source'] | undefined {
    if (!stackFrame) return undefined;

    // Match patterns like "at functionName (file:line:column)" or "at file:line:column"
    const match = stackFrame.match(/at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/);

    if (!match) return undefined;

    const [, , file, line, column] = match as unknown as [
      string,
      string | undefined,
      string,
      string,
      string,
    ];

    return {
      file: file.replace(/^.*\//, ''), // Get just filename
      line: parseInt(line, 10),
      column: parseInt(column, 10),
    };
  }
}
