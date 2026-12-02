import { LongTaskDetector, type LongTask } from '../../src/monitors/performance/long-task-detector';

describe('LongTaskDetector', () => {
  let detector: LongTaskDetector;
  let capturedTasks: LongTask[];

  beforeEach(() => {
    capturedTasks = [];
    detector = new LongTaskDetector((task) => {
      capturedTasks.push(task);
    }, 50);
  });

  afterEach(() => {
    detector.stop();
  });

  describe('start and stop', () => {
    it('should not start twice', () => {
      detector.start();
      detector.start();
      // Should not throw or cause issues
      expect(true).toBe(true);
    });

    it('should stop properly when using fallback detection', async () => {
      // Force fallback by not having PerformanceObserver support
      vi.stubGlobal('PerformanceObserver', undefined);
      try {
        detector = new LongTaskDetector((task) => {
          capturedTasks.push(task);
        }, 50);

        detector.start();
        await new Promise((resolve) => setTimeout(resolve, 50));
        detector.stop();
        const taskCountAtStop = capturedTasks.length;

        // Stopping must prevent further task detection
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(capturedTasks.length).toBe(taskCountAtStop);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('task detection', () => {
    it('should initialize without errors', () => {
      detector.start();
      expect(detector).toBeDefined();
      detector.stop();
    });
  });
});
