import { type DevInspector } from '../../core/inspector';
import { ErrorTracker, type ErrorInfo } from './error-tracker';
import { SourceMapSupport } from './source-map-support';

export class ErrorMonitor {
  private inspector: DevInspector;
  private errorTracker: ErrorTracker;
  private sourceMapSupport: SourceMapSupport;
  private isActive: boolean = false;
  /** Set while a window error/rejection event is being tracked (vs. trackError()). */
  private trackingUncaught = false;

  constructor(inspector: DevInspector) {
    this.inspector = inspector;
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- 1.x behaviour: the tracker does not await the handler
    this.errorTracker = new ErrorTracker(this.handleError.bind(this));
    this.sourceMapSupport = new SourceMapSupport();
  }

  start(): void {
    if (this.isActive) return;

    this.installErrorHandlers();
    this.isActive = true;
  }

  stop(): void {
    if (!this.isActive) return;

    this.uninstallErrorHandlers();
    this.isActive = false;
  }

  // One subscription per event type: window.onerror / onunhandledrejection are left
  // to the page (setting them as well reported every error twice and returning true
  // from onerror hid the error from the browser console).
  private installErrorHandlers(): void {
    window.addEventListener('error', this.handleErrorEvent);
    window.addEventListener('unhandledrejection', this.handleRejectionEvent);
  }

  private uninstallErrorHandlers(): void {
    window.removeEventListener('error', this.handleErrorEvent);
    window.removeEventListener('unhandledrejection', this.handleRejectionEvent);
  }

  private handleErrorEvent = (event: ErrorEvent): void => {
    this.trackUncaught(() => this.errorTracker.trackError(event, 'error'));
  };

  private handleRejectionEvent = (event: PromiseRejectionEvent): void => {
    this.trackUncaught(() => this.errorTracker.trackError(event, 'unhandledRejection'));
  };

  private trackUncaught(track: () => void): void {
    this.trackingUncaught = true;
    try {
      track();
    } finally {
      this.trackingUncaught = false;
    }
  }

  private async handleError(errorInfo: ErrorInfo): Promise<void> {
    // Window errors and rejections are uncaught; errors passed to trackError() are caught.
    const uncaught = this.trackingUncaught;
    // Enhance stack trace with source maps if available
    if (errorInfo.stack && this.sourceMapSupport.isEnabled()) {
      try {
        errorInfo.stack = await this.sourceMapSupport.enhanceStackTrace(errorInfo.stack);
      } catch (error) {
        console.debug('Failed to enhance stack trace:', error);
      }
    }

    // Store in circular buffer
    const storage = this.inspector.getStorage('error');
    storage.push(errorInfo);

    // Emit events
    this.inspector.getEvents().emit(uncaught ? 'error:uncaught' : 'error:caught', errorInfo);

    // Call error callback
    this.inspector.getConfig().onError?.(new Error(errorInfo.message));
  }

  // Public API
  trackError(error: Error): void {
    this.errorTracker.trackError(error);
  }

  getErrorGroups() {
    return this.errorTracker.getGroups();
  }

  getErrorStats() {
    return this.errorTracker.getErrorStats();
  }

  clearErrors(): void {
    this.errorTracker.clearGroups();
    const storage = this.inspector.getStorage('error');
    storage.clear();
  }

  addIgnorePattern(pattern: RegExp): void {
    this.errorTracker.addIgnorePattern(pattern);
  }

  enableSourceMaps(enabled: boolean): void {
    this.sourceMapSupport.setEnabled(enabled);
  }
}
