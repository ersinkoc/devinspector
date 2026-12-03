import { type DevInspector } from '../../src/core/inspector';
import { PerformanceMonitor } from '../../src/monitors/performance/performance-monitor';

describe('PerformanceMonitor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stop() drops a throttled performance:data emission that is still pending', () => {
    const emit = vi.fn();
    const inspector = {
      getStorage: () => ({ set: () => {} }),
      getConfig: () => ({}),
      getEvents: () => ({ emit }),
    } as unknown as DevInspector;
    const monitor = new PerformanceMonitor(inspector);
    const handleFPSData = (
      monitor as unknown as { handleFPSData(data: { fps: number; droppedFrames: number }): void }
    ).handleFPSData.bind(monitor);

    monitor.start();
    handleFPSData({ fps: 60, droppedFrames: 0 });
    handleFPSData({ fps: 59, droppedFrames: 0 }); // throttled: emitted on the trailing edge
    const emitted = emit.mock.calls.filter(([name]) => name === 'performance:data').length;
    monitor.stop();

    vi.advanceTimersByTime(1000);
    expect(emit.mock.calls.filter(([name]) => name === 'performance:data')).toHaveLength(emitted);
  });
});
