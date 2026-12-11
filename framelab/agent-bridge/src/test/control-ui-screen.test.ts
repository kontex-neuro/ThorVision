import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

// The whole screen, driven through a small stand-in DOM: the analysis list, the confirmation that
// every camera change needs, and the problem block with its copy fallback. No device is involved.
const starters = readFileSync(new URL('../../control-ui/starters.js', import.meta.url), 'utf8');
const source = starters + readFileSync(new URL('../../control-ui/app.js', import.meta.url), 'utf8')
  .replace(/pollStatus\(\); pollFrame\(\);\s*$/, '');
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);

class El {
  children: (El | string)[] = []; parent?: El; dataset: Record<string, string> = {}; style: Record<string, string> = {};
  hidden = false; disabled = false; checked = false; open = false; className = ''; value = ''; type = ''; name = ''; alt = '';
  onclick?: () => unknown; onchange?: () => unknown; reset?: unknown;
  classList = { add: (name: string) => { this.className = (this.className + ' ' + name).trim(); },
    remove: (name: string) => { this.className = this.className.split(' ').filter((item) => item !== name).join(' '); } };
  constructor(public tag = 'div', public id = '') {}
  get textContent(): string { return this.children.map((child) => typeof child === 'string' ? child : child.textContent).join(''); }
  set textContent(value: string) { this.children = value ? [String(value)] : []; }
  set innerHTML(value: string) { this.children = value ? [new El('svg')] : []; }
  get childElementCount() { return this.children.filter((child) => typeof child !== 'string').length; }
  get elements() { return this.children.filter((child): child is El => typeof child !== 'string'); }
  append(...items: (El | string)[]) { for (const item of items) { if (typeof item !== 'string') { item.remove(); item.parent = this; } this.children.push(item); } }
  replaceChildren(...items: (El | string)[]) { this.children = []; this.append(...items); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); this.parent = undefined; }
  matches(selector: string) { return selector.startsWith('.') ? this.className.split(' ').includes(selector.slice(1)) : this.tag === selector; }
  querySelectorAll(selector: string): El[] { return this.elements.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
  closest(selector: string): El | undefined { return this.matches(selector) ? this : this.parent?.closest(selector); }
  focus() {} select() {} removeAttribute() {}
}

type Call = { path: string; body?: { action?: string; digest?: string; id?: string } };
function screen(status: () => object, options: { clipboard?: boolean } = {}) {
  const calls: Call[] = [], copied: string[] = [], elements = new Map<string, El>();
  const $ = (id: string) => {
    let element = elements.get(id);
    if (!element) {
      element = new El('div', id); elements.set(id, element);
      if (/^r-[a-z]+$/.test(id)) { const glyph = new El('span'); glyph.className = 'glyph'; element.append(glyph); }
    }
    return element;
  };
  // The parts of the page structure that the script walks through.
  for (const card of ['problem', 'step', 'offline']) $(card).className = 'card';
  $('problem').append($('problem-ask')); $('step').append($('copy-fallback')); $('offline').append($('offline-starters'));
  const body = new El('body');
  const ui: {
    refresh(): Promise<void>; pick(): string | undefined; pending(): { action: string } | undefined; fail(message: string): void;
  } = runInNewContext(source + '\n({ refresh, pick: () => pick, pending: () => pending, fail: (message) => { notice = message; render(); } })', {
    URLSearchParams, AbortSignal, Date, JSON, Number, Math, Object, Response,
    setTimeout: () => 0, clearTimeout() {}, location: { search: '', hash: '' }, sessionStorage: { getItem: () => 'test-token' },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Option: class extends El { constructor(text: string, value: string) { super('option'); this.textContent = text; this.value = value; } },
    navigator: { clipboard: { writeText: async (text: string) => { if (options.clipboard === false) throw new Error('blocked'); copied.push(text); } } },
    document: { body, title: '', getElementById: $, createElement: (tag: string) => new El(tag), addEventListener() {}, execCommand: () => false },
    fetch: async (path: string, init: RequestInit) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      if (path !== '/api/status') calls.push({ path, body });
      if (path === '/api/status') return Response.json(status());
      if (path === '/api/review') return Response.json({ id: 'review-1', action: body.action, digest: body.digest, camera: 'cam', activeDigest: A, revision: 3 });
      return Response.json({ ok: true });
    },
  });
  const rows = () => $('analysis-list').elements.map((row) => ({ input: row.querySelector('input')!, text: row.textContent }));
  const choose = (digest: string) => { const input = rows().find((row) => row.input.value === digest)!.input; input.checked = true; return input.onchange!(); };
  return { ui, $, calls, copied, rows, choose, view: () => body.dataset.view };
}
const running = (overrides: object = {}) => ({ camera: 'cam', cameras: [{ id: 'cam', name: 'Camera', discovered: true }],
  state: { cameras: { cam: { active: { digest: A, name: 'Tracker A' }, run: { state: 'running' } } } },
  packages: [{ digest: A, ready: true, manifest: { name: 'Tracker A' }, report: { passed: true, frames: 12 } },
    { digest: B, ready: true, manifest: { name: 'Tracker B' }, report: { passed: true, frames: 12 } }],
  candidate: null, hasProject: false, busy: false, authoring: false, operation: { state: 'idle', message: '' }, ...overrides });

it('changing a live format needs an explicit restart and discards stale selections', async () => {
  const capture = { state: 'live', current: { revision: 'old', label: '1280 × 960 · 30 FPS · JPEG' },
    choices: [{ id: 'new', label: '640 × 480 · 30 FPS · JPEG' }] };
  const f = screen(() => running({ capture }));
  await f.ui.refresh(); assert.equal(f.$('capture-edit').hidden, false);
  f.$('capture-edit').onclick!();
  f.$('capture-cancel').onclick!(); assert.equal(f.$('capture-controls').hidden, true);
  f.$('capture-edit').onclick!();
  capture.current.revision = 'changed'; await f.ui.refresh();
  assert.equal(f.$('capture-controls').hidden, true); assert.deepEqual(f.calls, []);
  f.$('capture-edit').onclick!();
  f.$('capture-format').value = 'new'; f.$('capture-format').onchange!();
  assert.equal(f.$('capture-start').textContent, 'Restart camera');
  await f.$('capture-start').onclick!();
  assert.deepEqual(f.calls, [{ path: '/api/preview/restart', body: { camera: 'cam', choice: 'new', previous: 'changed' } }]);
});

it('camera preview start is a separate human action and waiting never claims live video', async () => {
  let capture = { state: 'available', message: 'Choose a camera format.', choices: [{ id: 'a'.repeat(64), label: '640 × 480 · 30 FPS · JPEG' }] };
  const f = screen(() => running({ capture }));
  await f.ui.refresh();
  assert.equal(f.$('capture-controls').hidden, false);
  f.$('capture-format').value = capture.choices[0].id;
  await f.$('capture-start').onclick!();
  assert.deepEqual(f.calls.map(call => call.path), ['/api/preview/start']);
  assert.equal(f.ui.pending(), undefined);
  capture = { ...capture, state: 'waiting', message: 'Preview waiting for camera capture.' };
  await f.ui.refresh();
  assert.equal(f.$('capture-controls').hidden, true);
  assert.equal(f.$('empty').textContent, capture.message);
  assert.equal(f.$('capture-status').textContent, capture.message);
});

it('saved work opens with demos and no pending analysis until this session claims it, retaining history', async () => {
  let currentSession = false;
  const f = screen(() => running({ hasProject: true, candidate: { digest: C, name: 'Saved draft', dirty: false, currentSession },
    operation: { state: 'failed', message: 'Previous session test failed' },
    demo: { options: [{ digest: B, label: 'Person detector', prompt: 'Detect people' }] } }));
  await f.ui.refresh();
  assert.equal(f.$('step-title').textContent, 'Choose a demo');
  assert.equal(f.$('r-candidate-word').textContent, 'None waiting');
  assert.equal(f.$('prepare').hidden, true);
  assert.equal(f.$('problem').hidden, true);
  assert.deepEqual(f.rows().map((row) => row.input.value), ['', A, B]);
  assert.deepEqual(f.calls, []);
  currentSession = true;
  await f.ui.refresh();
  assert.equal(f.$('problem').hidden, false);
  assert.equal(f.$('r-candidate-word').textContent, 'Failed');
  assert.deepEqual(f.calls, []);
});

it('picking in the analysis list only selects; switching needs the button and then the confirmation', async () => {
  const f = screen(() => running());
  await f.ui.refresh();
  assert.deepEqual(f.rows().map((row) => [row.input.value, row.input.checked]), [['', false], [A, true], [B, false]]);
  assert.match(f.rows()[1]!.text, /Tracker A.*on camera/);
  assert.equal(f.$('switch').disabled, true);
  assert.equal(f.$('stop').hidden, false);
  f.choose(B);
  assert.equal(f.ui.pick(), B);
  assert.deepEqual(f.calls, []);
  assert.equal(f.$('switch').disabled, false);
  assert.equal(f.$('switch').textContent, 'Switch analysis');
  assert.equal(f.$('analysis-help').textContent, 'Nothing changes on the camera until you confirm.');
  await f.$('switch').onclick!();
  assert.deepEqual(f.calls, [{ path: '/api/review', body: { action: 'apply', digest: B } }]);
  assert.equal(f.view(), 'confirm');
  assert.equal(f.$('confirm-title').textContent, 'Run Tracker B on Camera?');
  assert.match(f.$('confirm-message').textContent, /It replaces Tracker A\. You can switch back/);
  assert.equal(f.$('confirm-yes').textContent, 'Run on camera');
  await f.$('confirm-yes').onclick!();
  const after = f.calls as Call[];
  assert.deepEqual(after.map((call) => call.path), ['/api/review', '/api/execute']);
  assert.deepEqual(after[1]!.body, { id: 'review-1' });
});

it('no analysis is a list entry that leads to a reviewed stop, the same as the Stop analysis button', async () => {
  for (const route of ['list', 'button'] as const) {
    const f = screen(() => running());
    await f.ui.refresh();
    if (route === 'list') {
      f.choose('');
      assert.equal(f.$('switch').textContent, 'Stop analysis');
      assert.deepEqual(f.calls, []);
      await f.$('switch').onclick!();
    } else await f.$('stop').onclick!();
    assert.deepEqual(f.calls, [{ path: '/api/review', body: { action: 'stop' } }]);
    assert.equal(f.view(), 'confirm');
    assert.equal(f.$('confirm-title').textContent, 'Stop the analysis on Camera?');
    assert.equal(f.ui.pending()?.action, 'stop');
    f.$('confirm-no').onclick!();
    assert.equal(f.view(), 'main');
    assert.ok(!f.calls.some((call) => call.path === '/api/execute'));
  }
});

it('a pick is dropped when its analysis stops being ready, and the unchanged choice cannot be switched to', async () => {
  let ready = true;
  const f = screen(() => { const value = running(); value.packages[1]!.ready = ready; return value; });
  await f.ui.refresh();
  f.choose(B);
  ready = false;
  await f.ui.refresh();
  assert.equal(f.ui.pick(), undefined);
  assert.deepEqual(f.rows().map((row) => [row.input.value, row.input.checked]), [['', false], [A, true]]);
  assert.equal(f.$('switch').disabled, true);
  await f.$('switch').onclick!();
  assert.deepEqual(f.calls, []);
  assert.match(f.$('problem-message').textContent, /Pick a different analysis first/);
});

it('an empty list says that nothing is ready for the current runtime rather than that nothing was tested', async () => {
  const f = screen(() => running({ state: { cameras: { cam: {} } },
    packages: [{ digest: A, ready: false, manifest: { name: 'Tracker A' }, report: { passed: true, frames: 12 } }] }));
  await f.ui.refresh();
  assert.deepEqual(f.rows().map((row) => row.input.value), ['']);
  assert.match(f.rows()[0]!.text, /No analysis.*On camera now/);
  assert.equal(f.$('analysis-help').textContent, 'No saved analyses are ready for the current device runtime. Ask your agent to prepare and test one.');
  assert.equal(f.$('stop').hidden, true);
});

it('a failed test shows the device message; the request is copied, or shown to copy by hand when the clipboard is blocked', async () => {
  const failed = () => running({ state: { cameras: { cam: {} } }, hasProject: true, candidate: { digest: C, dirty: false },
    operation: { state: 'failed', message: 'processor raised KeyError on frame 3' } });
  for (const clipboard of [true, false]) {
    const f = screen(failed, { clipboard });
    await f.ui.refresh();
    assert.equal(f.$('problem').hidden, false);
    assert.equal(f.$('problem').dataset.tone, 'error');
    assert.equal(f.$('problem-message').textContent, 'processor raised KeyError on frame 3');
    assert.equal(f.$('problem-action').textContent, 'Test again');
    assert.equal(f.$('step').hidden, true);
    assert.equal(f.$('r-candidate').dataset.kind, 'bad');
    const ask = f.$('problem-ask').elements[0]!;
    assert.match(ask.textContent, /Ask your agent to fix it/);
    await ask.onclick!();
    if (clipboard) {
      assert.equal(f.copied.length, 1);
      assert.match(f.copied[0]!, /processor raised KeyError on frame 3/);
      assert.match(ask.textContent, /Copied/);
      assert.equal(f.$('copy-fallback').hidden, true);
    } else {
      assert.equal(f.copied.length, 0);
      assert.equal(f.$('copy-fallback').hidden, false);
      assert.match(f.$('copy-text').value, /processor raised KeyError on frame 3/);
      assert.equal(f.$('copy-fallback').closest('.card'), f.$('problem'));
    }
    assert.deepEqual(f.calls, []);
  }
});

it('an action that did not go through and an unreachable service both show the error and offer the agent', async () => {
  const f = screen(() => running());
  await f.ui.refresh();
  f.ui.fail('camera activation changed');
  assert.equal(f.$('problem-title').textContent, 'That didn’t go through');
  assert.equal(f.$('problem-message').textContent, 'camera activation changed');
  await f.$('problem-ask').elements[0]!.onclick!();
  assert.match(f.copied[0]!, /camera activation changed/);

  const offline = screen(() => { throw new Error('device extension service unreachable'); });
  await offline.ui.refresh();
  assert.equal(offline.view(), 'offline');
  assert.equal(offline.$('offline-error').hidden, false);
  assert.equal(offline.$('offline-error').textContent, 'device extension service unreachable');
  const help = offline.$('offline-starters').elements[0]!;
  assert.match(help.textContent, /Ask your agent to check the connection/);
  await help.onclick!();
  assert.match(offline.copied[0]!, /device extension service unreachable/);
  assert.deepEqual(offline.calls, []);
});
