/**
 * Real-browser checks of the panel, console capture and hotkeys (Chromium):
 * the browser's HTML parser and resource loading (so an unescaped
 * `<img onerror>` would really run), trusted keyboard input and real clicks.
 * Run with `npm run test:browser`.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import DevInspector, { OriginalDevInspector } from '../../src/index';

declare global {
  interface Window {
    __xss?: string[];
  }
}

const created: { destroy(): void }[] = [];

beforeEach(() => {
  window.__xss = [];
});

afterEach(() => {
  created.splice(0).forEach((inspector) => inspector.destroy());
  document.body.replaceChildren();
  delete window.__xss;
});

function inspector(config: ConstructorParameters<typeof DevInspector>[0] = {}) {
  const instance = new DevInspector({ enabled: true, ...config });
  created.push(instance);
  return instance;
}

const frames = (count = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) =>
      left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1));
    step(count);
  });

/** Gives injected images, iframes and event handlers time to load and run. */
async function settle() {
  await frames(3);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await frames(2);
}

/** Markup that runs code (and records it in window.__xss) if it is ever parsed as HTML. */
const payloads = (tag: string) => [
  `<img src="/__test/status?code=404&${tag}" onerror="window.__xss.push('img ${tag}')">`,
  `<svg onload="window.__xss.push('svg ${tag}')"></svg>`,
  `<iframe srcdoc="<script>parent.__xss.push('iframe ${tag}')</script>"></iframe>`,
  `"><script>window.__xss.push('script ${tag}')</script>`,
  `' onmouseover='window.__xss.push("attr ${tag}")' x='`,
];

const executable = 'img, svg, iframe, script, [onerror], [onload], [onmouseover]';

const panelOf = () => document.querySelector<HTMLElement>('.devinspector-panel')!;
const widgetOf = () => document.querySelector<HTMLElement>('.devinspector-widget')!;
/** The header with its controls must fit inside the minimized panel (overflow: hidden). */
function expectMinimized() {
  const panel = panelOf().getBoundingClientRect();
  const header = panelOf().firstElementChild!.getBoundingClientRect();
  const close = panelOf().querySelector('[data-action="close"]')!.getBoundingClientRect();
  expect(panel.height).toBeLessThan(80);
  expect(close.bottom).toBeLessThanOrEqual(panel.bottom);
  expect(header.bottom).toBeLessThanOrEqual(panel.bottom);
}

const button = (label: string) =>
  [...panelOf().querySelectorAll<HTMLButtonElement>('button')].find((candidate) =>
    candidate.textContent.trim().startsWith(label)
  )!;

describe('DevInspector: panel', () => {
  // The payloads are logged on purpose; keep them out of the test output.
  const quiet = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = quiet.map((level) => console[level]);
  beforeEach(() => quiet.forEach((level) => (console[level] = () => undefined)));
  afterEach(() => quiet.forEach((level, index) => (console[level] = saved[index]!)));

  test('captured values are shown as text: nothing in them runs', async () => {
    const devtools = inspector();
    const console_ = payloads('console');
    console.log(console_[0], { nested: console_[1] });
    console.warn(console_[2]);
    console.error(new Error(console_[3]));
    console.info(console_[4]);
    for (const payload of payloads('fetch')) await fetch(payload).catch(() => undefined);
    const xhr = new XMLHttpRequest();
    xhr.open('GET', payloads('xhr')[0]!);
    await new Promise((resolve) => {
      xhr.addEventListener('loadend', resolve);
      xhr.send();
    });
    devtools.track(payloads('track')[0]!, { html: payloads('track')[1] });
    devtools.markStart(payloads('mark')[2]!);
    devtools.markEnd(payloads('mark')[2]!);
    await expect
      .poll(() => devtools.getEntries('network').every((entry) => entry.status !== 'pending'))
      .toBe(true);
    // Errors come in through import() (an uncaught error would fail the test run).
    const snapshot = devtools.export();
    snapshot.data.errors = payloads('error').map((message, index) => ({
      id: `e${index}`,
      type: 'JavaScript Error' as const,
      message,
      stack: message,
      timestamp: Date.now(),
    }));
    devtools.import(snapshot);

    await userEvent.click(widgetOf());
    expect(panelOf().style.display).toBe('flex');
    const texts: string[] = [];
    for (const tab of ['Network', 'Console', 'Performance', 'Errors']) {
      await userEvent.click(button(tab));
      await settle();
      texts.push(panelOf().textContent);
      expect(panelOf().querySelectorAll(executable)).toHaveLength(0);
    }
    // Request details render the URL again.
    await userEvent.click(button('Network'));
    await userEvent.click(panelOf().querySelector<HTMLElement>('[data-action="select-request"]')!);
    expect(panelOf().textContent).toContain('Request details');
    await settle();
    texts.push(panelOf().textContent);
    // Hovering every element would fire an injected onmouseover attribute.
    for (const element of panelOf().querySelectorAll<HTMLElement>('div, span, strong'))
      element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

    expect(window.__xss).toEqual([]);
    expect(panelOf().querySelectorAll(executable)).toHaveLength(0);
    const all = texts.join('\n');
    for (const payload of [
      console_[0]!,
      ...console_.slice(2),
      JSON.stringify(console_[1]).slice(1, -1),
      payloads('fetch')[0]!,
      payloads('xhr')[0]!,
      ...payloads('error'),
    ])
      expect(all).toContain(payload);
    expect(all).toContain(JSON.stringify(payloads('track')[1]).slice(1, -1));
  });

  test('widget, tabs, minimize and close work with real clicks', async () => {
    const devtools = inspector();
    const shown: string[] = [];
    devtools.on('inspector:show', () => shown.push('show'));
    devtools.on('inspector:hide', () => shown.push('hide'));
    expect(widgetOf().style.display).not.toBe('none');
    expect(panelOf().style.display).toBe('none');

    await userEvent.click(widgetOf());
    expect(panelOf().style.display).toBe('flex');
    expect(widgetOf().style.display).toBe('none');
    const box = panelOf().getBoundingClientRect();
    expect(box.right).toBeLessThanOrEqual(window.innerWidth);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);

    console.log('shown in the console tab');
    await userEvent.click(button('Console'));
    expect(panelOf().textContent).toContain('shown in the console tab');
    await userEvent.click(button('Clear'));
    await frames();
    expect(panelOf().textContent).toContain('No console logs');

    await userEvent.click(panelOf().querySelector<HTMLElement>('[data-action="minimize"]')!);
    expectMinimized();
    await userEvent.click(panelOf().querySelector<HTMLElement>('[data-action="minimize"]')!);
    expect(panelOf().getBoundingClientRect().height).toBeGreaterThan(200);

    await userEvent.click(panelOf().querySelector<HTMLElement>('[data-action="close"]')!);
    expect(panelOf().style.display).toBe('none');
    expect(widgetOf().style.display).toBe('flex');
    expect(shown).toEqual(['show', 'hide']);
  });

  test('legacy OriginalDevInspector panels show captured markup as text', async () => {
    const devtools = new OriginalDevInspector({ enabled: true });
    created.push(devtools);
    await new Promise<void>((resolve) => devtools.on('inspector:ready', () => resolve()));
    for (const payload of payloads('legacy-console')) console.log(payload);
    console.error(payloads('legacy-error')[0]);
    for (const payload of payloads('legacy-fetch')) await fetch(payload).catch(() => undefined);
    devtools.show();
    await settle();
    expect(window.__xss).toEqual([]);
    const root = document.querySelector('.devinspector-panel')!;
    expect(root).not.toBeNull();
    expect(root.querySelectorAll(executable)).toHaveLength(0);
  });
});

describe('DevInspector: console capture', () => {
  test('the console in place before the inspector still gets every call, with its receiver', async () => {
    const calls: { level: string; self: unknown; args: unknown[] }[] = [];
    const saved = { log: console.log, error: console.error };
    // Stand-ins for the browser console that record what reaches them.
    console.log = function (this: unknown, ...args: unknown[]) {
      calls.push({ level: 'log', self: this, args });
    };
    console.error = function (this: unknown, ...args: unknown[]) {
      calls.push({ level: 'error', self: this, args });
    };
    const before = console.log;
    try {
      const devtools = inspector();
      expect(console.log).not.toBe(before);
      const value = { a: 1, big: 10n, self: null as unknown };
      value.self = value;
      console.log('text', value);
      const { error } = console;
      error('detached call');
      expect(calls).toEqual([
        { level: 'log', self: console, args: ['text', value] },
        { level: 'error', self: console, args: ['detached call'] },
      ]);
      const [second, first] = devtools.getEntries('console');
      expect(first!.message).toBe('text {\n  "a": 1,\n  "big": "10n",\n  "self": "[Circular]"\n}');
      expect(second).toMatchObject({ level: 'error', message: 'detached call' });
      devtools.destroy();
      expect(console.log).toBe(before);
    } finally {
      Object.assign(console, saved);
    }
  });

  test('logging from inside a capture listener does not recurse', () => {
    const devtools = inspector();
    let calls = 0;
    devtools.on('console:log', () => {
      calls++;
      console.log('from the listener');
    });
    console.log('outer');
    expect(calls).toBe(1);
    expect(devtools.getEntries('console').map((entry) => entry.message)).toEqual(['outer']);
  });
});

describe('DevInspector: hotkeys', () => {
  test('Ctrl+Shift+D toggles and Ctrl+Shift+M minimizes, with trusted key presses', async () => {
    const devtools = inspector();
    const prevented: boolean[] = [];
    const record = (event: KeyboardEvent) => prevented.push(event.defaultPrevented);
    window.addEventListener('keydown', record);
    try {
      await userEvent.keyboard('{Control>}{Shift>}D{/Shift}{/Control}');
      expect(panelOf().style.display).toBe('flex');
      await userEvent.keyboard('{Control>}{Shift>}D{/Shift}{/Control}');
      expect(panelOf().style.display).toBe('none');

      await userEvent.keyboard('{Control>}{Shift>}M{/Shift}{/Control}');
      expect(panelOf().style.display).toBe('flex');
      expectMinimized();
      await userEvent.keyboard('{Control>}{Shift>}M{/Shift}{/Control}');
      expect(panelOf().getBoundingClientRect().height).toBeGreaterThan(200);
      // The combos are consumed; the modifier presses themselves are not.
      expect(prevented.filter(Boolean)).toHaveLength(4);

      // Plain typing does nothing.
      const input = document.createElement('input');
      document.body.append(input);
      await userEvent.click(input);
      await userEvent.keyboard('dm');
      expect(input.value).toBe('dm');
      expect(panelOf().style.display).toBe('flex');

      devtools.destroy();
      await userEvent.keyboard('{Control>}{Shift>}D{/Shift}{/Control}');
      expect(document.querySelector('.devinspector-panel')).toBeNull();
      expect(prevented.at(-1)).toBe(false);
    } finally {
      window.removeEventListener('keydown', record);
    }
  });

  test('custom combos with Alt; disabled combos stay free for the page', async () => {
    inspector({ hotkeys: { toggle: 'Alt+K', minimize: '' } });
    await userEvent.keyboard('{Control>}{Shift>}D{/Shift}{/Control}');
    expect(panelOf().style.display).toBe('none');
    await userEvent.keyboard('{Alt>}k{/Alt}');
    expect(panelOf().style.display).toBe('flex');
    await userEvent.keyboard('{Control>}{Shift>}M{/Shift}{/Control}');
    expect(panelOf().getBoundingClientRect().height).toBeGreaterThan(200);
  });
});
