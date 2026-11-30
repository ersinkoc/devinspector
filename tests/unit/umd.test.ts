import DevInspector from '../../src/umd';
import * as api from '../../src/index';

describe('UMD entry', () => {
  it('exposes the inspector class as the global value with named exports as statics', () => {
    expect(DevInspector).toBe(api.default);
    const statics = DevInspector as unknown as Record<string, unknown>;
    expect(statics.DevInspector).toBe(api.DevInspector);
    expect(statics.BasePlugin).toBe(api.BasePlugin);
    expect(statics.OriginalDevInspector).toBe(api.OriginalDevInspector);
    expect(statics.VERSION).toBe(api.VERSION);
    expect(statics.default).toBe(api.default);
  });
});
