// The UMD export subpaths are typed as the DevInspector class with the named exports as statics.
import DevInspector = require('@oxog/devinspector/dist/devinspector.umd.js');
import DevInspectorMin = require('@oxog/devinspector/dist/devinspector.umd.min.js');

const inspector: InstanceType<typeof DevInspector> = new DevInspector({ enabled: false });
inspector.destroy();
const Base: typeof DevInspector.BasePlugin = DevInspectorMin.BasePlugin;
const version: string = DevInspector.VERSION;
void [Base, version];
