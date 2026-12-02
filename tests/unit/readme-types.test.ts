// README TypeScript examples must type-check (npm run typecheck covers tests/).
import DevInspector, {
  BasePlugin,
  type DevInspectorConfig,
  type InspectorNetworkEntry,
} from '../../src/index';

class AppComponent {
  private inspector!: DevInspector;

  ngOnInit() {
    this.inspector = new DevInspector({ enabled: true });
  }

  ngOnDestroy() {
    this.inspector.destroy();
  }
}

export class MyPlugin extends BasePlugin {
  name = 'my-plugin';
  version = '1.0.0';
  override description = 'My custom plugin';

  async onInstall() {
    this.events.on('network:request', this.handleRequest.bind(this));
  }

  override onUninstall() {}

  handleRequest(request: InspectorNetworkEntry) {
    return request.url;
  }
}

const config: DevInspectorConfig = {
  enabled: process.env.NODE_ENV !== 'production',
  position: 'bottom-right',
  theme: 'auto',
  hotkeys: { toggle: 'ctrl+shift+d', minimize: 'ctrl+shift+m' },
  features: {
    network: true,
    console: true,
    performance: true,
    errors: true,
    state: true,
    dom: true,
    storage: true,
  },
  maxNetworkEntries: 1000,
  maxConsoleEntries: 500,
  captureStackTraces: true,
  networkFilters: { hideAssets: false, hideCached: false },
  onError: (error) => error.message,
  onPerformanceIssue: (issue) => issue.type,
};

describe('README TypeScript examples', () => {
  it('compile and run', async () => {
    const component = new AppComponent();
    component.ngOnInit();
    const inspector = new DevInspector(config);
    await inspector.use(new MyPlugin());
    inspector.on('network:request', (request) => request.url);
    inspector.on('error:uncaught', (error) => error.message);
    inspector.destroy();
    component.ngOnDestroy();
  });
});
