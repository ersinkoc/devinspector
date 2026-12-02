// @vitest-environment node
import DevInspector, { OriginalDevInspector, SimpleDevInspector } from '../../src/index';

describe('without a DOM (SSR / Node)', () => {
  it('constructing any inspector is a harmless no-op', async () => {
    expect(typeof window).toBe('undefined');
    const inspector = new DevInspector({ enabled: true });
    expect(inspector.isEnabled).toBe(false);
    inspector.show();
    inspector.toggle();
    inspector.track('x');
    inspector.markStart('a');
    expect(inspector.markEnd('a')).toBeUndefined();
    expect(inspector.export().data.network).toEqual([]);
    inspector.destroy();

    const simple = new SimpleDevInspector({ enabled: true });
    simple.destroy();

    const errors: unknown[] = [];
    const legacy = new OriginalDevInspector({
      enabled: true,
      onError: (error) => errors.push(error),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).toEqual([]);
    legacy.destroy();
  });
});
