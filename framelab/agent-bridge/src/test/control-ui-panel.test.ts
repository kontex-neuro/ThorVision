import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

// The two-slot camera panel (/ and /cameras), driven through a small stand-in DOM and a mocked
// panel API. No device, stream or agent is involved.
const html = readFileSync(new URL('../../control-ui/cameras.html', import.meta.url), 'utf8');
const starters = readFileSync(new URL('../../plugins/thorvision-framelab/hooks/prompt-binding.js', import.meta.url), 'utf8') +
  readFileSync(new URL('../../control-ui/starters.js', import.meta.url), 'utf8');
const regions = readFileSync(new URL('../../control-ui/regions.js', import.meta.url), 'utf8');
const templates = readFileSync(new URL('../../control-ui/prompt-templates.js', import.meta.url), 'utf8');
const source = starters + templates + regions + readFileSync(new URL('../../control-ui/cameras.js', import.meta.url), 'utf8').replace(/start\(\);\s*$/, '');
const legacyHtml = readFileSync(new URL('../../control-ui/index.html', import.meta.url), 'utf8');

class El {
  children: El[] = []; parentNode?: El; text = ''; dataset: Record<string, string> = {}; attributes: Record<string, string> = {};
  style: Record<string, string> = {}; hidden = false; disabled = false; className = ''; value = ''; type = ''; alt = ''; src = ''; href = ''; width = 0; height = 0;
  onclick?: (event?: { currentTarget: El }) => unknown; onchange?: () => unknown;
  open = false;
  get parentElement() { return this.parentNode; }
  get isConnected() { return Boolean(this.parentNode); }
  addEventListener() {}
  getContext() { return new Proxy({}, { get: () => () => {} }); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  constructor(public tagName = 'div', public doc?: FakeDocument) {}
  get id() { return this.attributes.id ?? ''; }
  set id(value: string) { this.attributes.id = value; }
  get textContent(): string { return this.text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value: string) { this.children = []; this.text = String(value ?? ''); }
  setAttribute(name: string, value: string) {
    if (name === 'id') this.id = value;
    else if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = value;
    else this.attributes[name] = value;
  }
  getAttribute(name: string) { return this.attributes[name]; }
  append(...items: (El | string)[]) {
    for (const item of items) {
      if (typeof item === 'string') { this.children.push(Object.assign(new El('#text'), { text: item })); continue; }
      item.remove(); item.parentNode = this; this.children.push(item);
    }
  }
  replaceChildren(...items: El[]) { for (const child of this.children) child.parentNode = undefined; this.children = []; this.append(...items); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((child) => child !== this); this.parentNode = undefined; }
  focus() { if (this.doc) this.doc.activeElement = this; }
  select() {}
  matches(selector: string): boolean {
    return selector.split(',').map((part) => part.trim()).some((part) => {
      const match = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/.exec(part);
      if (!match) return false;
      const [, tag, cls, attr] = match;
      if (tag && this.tagName !== tag) return false;
      if (cls && !this.className.split(' ').includes(cls)) return false;
      if (attr && !(attr.startsWith('data-') ? attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) in this.dataset : attr in this.attributes)) return false;
      return true;
    });
  }
  querySelectorAll(selector: string): El[] { return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
  closest(selector: string): El | undefined { return this.matches(selector) ? this : this.parentNode?.closest(selector); }
  find(predicate: (el: El) => boolean): El | undefined {
    for (const child of this.children) { if (predicate(child)) return child; const found = child.find(predicate); if (found) return found; }
    return undefined;
  }
  buttons() { return this.querySelectorAll('button'); }
}
type FakeDocument = ReturnType<typeof makeDocument>;
function makeDocument() {
  const listeners = new Map<string, ((event: object) => void)[]>();
  const doc = {
    hidden: false, activeElement: undefined as El | undefined, body: undefined as unknown as El, title: '',
    getElementById: (id: string) => doc.body.find((el) => el.id === id),
    createElement: (tag: string) => new El(tag, doc),
    createElementNS: (_ns: string, tag: string) => new El(tag, doc),
    querySelectorAll: (selector: string) => doc.body.querySelectorAll(selector),
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.set(type, [...listeners.get(type) ?? [], listener]); },
    dispatch: (type: string, event: object = {}) => { for (const listener of listeners.get(type) ?? []) listener({ preventDefault() {}, ...event }); },
  };
  doc.body = new El('body', doc);
  // Every element the page names, attached to the body, plus the three view buttons.
  for (const [, tag, id] of html.matchAll(/<(\w+)[^>]*\sid="([^"]+)"/g)) { const el = new El(tag, doc); el.id = id; doc.body.append(el); }
  doc.getElementById('examples-list')!.append(doc.getElementById('new-prompt')!);
  doc.getElementById('grid-prompt')!.append(doc.getElementById('prompt-content')!);
  doc.getElementById('decision')!.append(doc.getElementById('decision-body')!);
  for (const view of ['grid', 'profiles']) { const b = new El('button', doc); b.dataset.viewButton = view; doc.body.append(b); }
  return doc;
}

const A = 'usb-cam-a', B = 'usb-cam-b', C = 'usb-cam-c';
const choice = (n: string) => n.repeat(64);
const idle = (extra = {}) => ({ state: 'available', message: 'Choose a camera format, then start preview. Analysis stays unchanged.',
  choices: [{ id: choice('1'), label: '640 × 480 · 30 FPS · JPEG' }, { id: choice('2'), label: '1280 × 960 · 30 FPS · JPEG' }], ...extra });
const live = (extra = {}) => ({ state: 'live', message: 'Camera capture is active.', recording: false,
  current: { revision: choice('r'), label: '1280 × 960 · 30 FPS · JPEG', size: '1280 × 960' },
  choices: [{ id: choice('3'), label: '640 × 480 · 30 FPS · JPEG' }, { id: choice('4'), label: '1920 × 1080 · 30 FPS · H.265' }], ...extra });
const recordingCapture = () => ({ state: 'active', message: 'Recording is enabled for this camera.', recording: true,
  current: { revision: choice('q'), label: '1920 × 1080 · 30 FPS · H.265', size: '1920 × 1080' }, choices: [] });
type Status = { cameras: { id: string; name: string; capture: object }[]; slots: (string | null)[]; packages?: object[]; analysisCamera?: string | null; readiness?: { message: string; warning?: string | null } };
const statusOf = (slots: (string | null)[] = [A, null]): Status => ({ slots, cameras: [
  { id: A, name: 'AIO: Webcam gadget', capture: live() },
  { id: B, name: 'AIO: Industrial Camera', capture: idle() },
  { id: C, name: 'AIO: Portrait camera', capture: recordingCapture() },
] });
const envelope = (camera: string, receivedAt: number, extra = {}) => ({ camera, kind: 'raw', width: 720, height: 1280, jpeg: Buffer.from('jpeg').toString('base64'), receivedAt, sequence: '1', ...extra });

type Call = { path: string; body?: any; keepalive?: boolean };
let viewerCounter = 0;
type Demo = { options: { label: string; prompt: string }[] } | null | 'fail';
function panel(options: { status?: () => Status; frames?: (body: any) => Promise<Response> | Response; demo?: Demo;
  profiles?: object; cleanupReview?: object;
  clipboard?: (text: string) => Promise<void>; copyCommand?: boolean } = {}) {
  const copied: string[] = [];
  let select: (() => Response) | undefined;
  const calls: Call[] = [], timers: (() => unknown)[] = [], windowListeners = new Map<string, ((event: object) => void)[]>();
  const doc = makeDocument();
  let current = options.status ?? (() => statusOf());
  let analysisCamera: string | undefined;
  const revoked: string[] = [];
  let urls = 0;
  const ui = runInNewContext(source + `
    ({ start, loadExamples, refresh, requestFrames, assign, setView, focusSlot, render, visibleCameras, showFormat, openMenu,
       state: () => ({ slots: slots.slice(), seq, view, focusedSlot, viewer, slotsReady, frames, pageVisible, stopped, notice }) })`, {
    AbortSignal, Response, JSON, Date, Number, Math, Object, Array, Set, Map, Uint8Array, Promise, Error, String,
    Blob: class { constructor(public parts: unknown[], public options: object) {} },
    atob: (value: string) => Buffer.from(value, 'base64').toString('binary'),
    URL: { createObjectURL: () => 'blob:frame-' + ++urls, revokeObjectURL: (url: string) => { revoked.push(url); } },
    Option: class extends El { constructor(text: string, value: string) { super('option', doc); this.textContent = text; this.value = value; } },
    crypto: { randomUUID: () => 'viewer-' + ++viewerCounter },
    setTimeout: (fn: () => unknown) => { timers.push(fn); return timers.length; }, clearTimeout() {},
    location: { pathname: '/', search: '', hash: '' }, history: { replaceState() {} },
    sessionStorage: { getItem: () => 'test-token', setItem() {} },
    document: Object.assign(doc, { execCommand: () => !!options.copyCommand }),
    navigator: { clipboard: { writeText: options.clipboard ?? (async (text: string) => { copied.push(text); }) } },
    addEventListener: (type: string, listener: (event: object) => void) => { windowListeners.set(type, [...windowListeners.get(type) ?? [], listener]); },
    fetch: async (url: string, init: RequestInit & { keepalive?: boolean }) => {
      const path = url.replace(/^\/api\//, '');
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ path, body, ...(init.keepalive ? { keepalive: true } : {}) });
      if (path === 'demo') return options.demo === 'fail' ? new Response('{}', { status: 500 }) : Response.json({ demo: options.demo ?? null });
      if (path === 'panel/status') {
        const value = current();
        return value instanceof Response ? value : Response.json({ analysisCamera, ...value });
      }
      if (path === 'profiles') return Response.json(options.profiles ?? { profiles: [], cameras: [], busy: false });
      if (path === 'cleanup/review') return Response.json(options.cleanupReview ?? {});
      if (path === 'camera') { analysisCamera = body.camera; return Response.json({ camera: analysisCamera }); }
      if (path === 'panel/frames') return options.frames ? options.frames(body) : Response.json({ frames: {} });
      if (path === 'panel/select' && select) return select();
      return Response.json({ ok: true });
    },
  });
  const $ = (id: string) => doc.getElementById(id)!;
  const button = (text: string | RegExp) => doc.body.buttons().find((b) => typeof text === 'string' ? b.textContent === text : text.test(b.textContent));
  const fire = (type: string, event: object = {}) => { for (const listener of windowListeners.get(type) ?? []) listener(event); };
  return { ui, doc, $, calls, copied, timers, button, fire, revoked, setStatus: (next: () => Status) => { current = next; },
    setSelect: (next: () => Response) => { select = next; },
    // group/status is the read-only shared-analysis summary; it opens no stream.
    paths: () => calls.map((call) => call.path).filter((path) => path !== 'profiles') };
}
it('first launch attaches the server-chosen running cameras once and never starts or streams from status', async () => {
  const p = panel();
  await p.ui.refresh();
  assert.deepEqual(p.ui.state().slots, [A, null]);
  assert.deepEqual(p.paths(), ['panel/status']);
  // A later status with other slots does not take over this page's own choice.
  p.setStatus(() => statusOf([B, A]));
  await p.ui.refresh(); await p.ui.refresh();
  assert.deepEqual(p.ui.state().slots, [A, null]);
  assert.deepEqual(p.paths(), ['panel/status', 'panel/status', 'panel/status']);
  assert.ok(!p.calls.some((call) => /select|start|stop|frames|group\/(review|execute|frame)/.test(call.path)));
});

it('a single camera expands with a compact Add and empty previews still show both choices', async () => {
  const p = panel();
  await p.ui.refresh();
  assert.equal(p.$('tiles').className, 'tile-grid single');
  assert.equal(p.$('tiles').children.length, 1);
  assert.ok(p.$('add-preview').querySelector('button')?.textContent.includes('+ Add camera'));
  const empty = panel({ status: () => statusOf([null, null]) });
  await empty.ui.refresh();
  assert.equal(empty.$('tiles').children.length, 2);
  assert.equal(empty.$('add-preview').children.length, 0);
});

it('picking an idle camera selects it once through the panel API and syncs this viewer', async () => {
  const p = panel();
  await p.ui.refresh();
  p.ui.openMenu(1);
  const option = p.$('menu').querySelectorAll('button').find((b) => b.dataset.camera === B)!;
  assert.match(option.textContent, /Industrial Camera.*Open here · starts camera/);
  assert.match(p.$('menu').querySelectorAll('button').find((b) => b.dataset.camera === A)!.textContent, /Move from preview 1/);
  await option.onclick!();
  const made = p.calls.filter((c) => c.path !== 'panel/status' && c.path !== 'profiles');
  // The camera is selected first; only once the backend accepts it does this page change, request
  // frames for its new slots and save them.
  assert.deepEqual(made[0], { path: 'panel/select', body: { camera: B } });
  assert.deepEqual(made.slice(1).map((c) => [c.path, c.body]).sort(), [
    ['panel/frames', { viewer: p.ui.state().viewer, seq: 1, slots: [A, B], visible: [A, B] }],
    ['panel/slots', { slots: [A, B] }],
  ].sort());
  assert.deepEqual([...p.ui.state().slots], [A, B]);
  await p.ui.refresh(); await p.ui.requestFrames();
  assert.equal(p.calls.filter((c) => c.path === 'panel/select').length, 1);
});

it('a camera the backend refuses never replaces the live preview, is not saved and gets no frames', async () => {
  const p = panel({ status: () => statusOf([A, null]) });
  const refuse = p.ui as unknown as { assign(slot: number, camera: string): Promise<void> };
  await p.ui.refresh();
  p.setSelect?.(() => Response.json({ error: 'Start this camera through its device camera controls.' }, { status: 409 }));
  await refuse.assign(0, B);
  assert.deepEqual([...p.ui.state().slots], [A, null]);
  assert.ok(!p.paths().some((path) => path === 'panel/slots' || path === 'panel/frames'));
  assert.equal(p.$('error').textContent, 'Start this camera through its device camera controls.');
  assert.match(p.$('status').textContent, /could not be opened\. Preview 1 is unchanged/);
});

it('swap and move reuse this page\'s cameras without selecting or stopping anything', async () => {
  const p = panel({ status: () => statusOf([A, B]) });
  await p.ui.refresh();
  p.ui.openMenu(0);
  assert.match(p.$('menu').querySelectorAll('button').find((b) => b.dataset.camera === B)!.textContent, /Swap with preview 2/);
  await p.ui.assign(0, B);
  assert.deepEqual(p.ui.state().slots, [B, A]);
  assert.equal(p.$('status').textContent, 'Swapped cameras between previews 1 and 2.');
  assert.ok(!p.calls.some((c) => /select|stop|format/.test(c.path)));
  assert.deepEqual(p.calls.at(-1)?.body.slots, [B, A]);
});

it('closing releases this viewer\'s subscription immediately and never stops the device', async () => {
  const p = panel({ status: () => statusOf([A, C]) });
  await p.ui.refresh();
  p.ui.openMenu(1);
  const close = p.$('menu').querySelectorAll('button').find((b) => b.textContent === 'Close this preview')!;
  await close.onclick!();
  assert.deepEqual(p.ui.state().slots, [A, null]);
  assert.equal(p.$('status').textContent, 'Preview 2 closed. Recording continues.');
  const frames = p.calls.filter((c) => c.path === 'panel/frames');
  assert.deepEqual(frames.at(-1)?.body.slots, [A, null]);
  await p.ui.assign(0, null);
  assert.deepEqual(p.calls.filter((c) => c.path === 'panel/release').at(-1), { path: 'panel/release', body: { viewer: p.ui.state().viewer, seq: frames.at(-1)!.body.seq + 1 } });
  assert.deepEqual(p.calls.filter((c) => c.path === 'panel/slots').at(-1)?.body, { slots: [null, null] });
  assert.ok(!p.calls.some((c) => /stop|preview\/|group\/(review|execute|frame)/.test(c.path)));
});

it('focus renews only the focused camera; View other and Back to grid sit together and Escape returns', async () => {
  const p = panel({ status: () => statusOf([A, B]) });
  await p.ui.refresh();
  assert.deepEqual([...p.ui.visibleCameras()], [A, B]);
  p.button('Focus')!.onclick!();
  assert.equal(p.ui.state().focusedSlot, 0);
  assert.deepEqual([...p.ui.visibleCameras()], [A]);
  const back = p.$('back-grid'), other = p.$('view-other');
  assert.equal(back.parentNode, other.parentNode);
  assert.equal(other.textContent, 'View Industrial Camera');
  other.onclick!();
  assert.deepEqual([...p.ui.visibleCameras()], [B]);
  await p.ui.requestFrames();
  assert.deepEqual(p.calls.at(-1)?.body, { viewer: p.ui.state().viewer, seq: 1, slots: [A, B], visible: [B] });
  p.doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(p.ui.state().focusedSlot, null);
  assert.equal(p.$('tiles').children.length, 2);
});

it('analysis profiles release preview demand and return to the same grid', async () => {
  const p = panel({ status: () => statusOf([A, B]) });
  await p.ui.refresh();
  p.ui.setView('profiles');
  assert.deepEqual([...p.ui.visibleCameras()], []);
  await p.ui.requestFrames();
  assert.ok(!p.paths().includes('panel/frames'));
  p.ui.setView('grid');
  assert.deepEqual([...p.ui.visibleCameras()], [A, B]);
});

it('shows the number of cameras losing rollback before confirming a saved profile deletion', async () => {
  const digest = choice('a');
  const p = panel({
    profiles: { profiles: [{ digest, number: 1, name: 'Tracking', ready: true }], cameras: [], busy: false },
    cleanupReview: { id: 'cleanup-id', action: 'cleanup', plan: { packages: [digest], blocked: [],
      rollback_references: [A, B].map(camera => ({ camera, digest })) } },
  });
  await p.ui.refresh();
  p.ui.setView('profiles');
  const button = p.button('Delete');
  assert.ok(button?.onclick);
  await button.onclick({ currentTarget: button });
  const dialog = p.$('decision-body');
  assert.match(dialog.textContent, /2 cameras can no longer roll back to this version/);
  assert.deepEqual(dialog.buttons().map(b => b.textContent), ['Cancel', 'Delete profile']);
  assert.ok(!p.paths().includes('execute'));
});

for (const assigned of [false, true]) {
  it('shows rollback protection in the web deletion review with assigned=' + assigned, async () => {
    const digest = choice('a');
    const reasons = assigned ? ['active', 'previous'] : ['previous'];
    const p = panel({
      profiles: { profiles: [{ digest, number: 1, name: 'Tracking', ready: true }],
        cameras: assigned ? [{ id: A, name: 'Overhead', discovered: true, digest }] : [], busy: false },
      cleanupReview: { id: 'cleanup-id', action: 'cleanup', plan: { packages: [digest],
        blocked: [{ digest, reasons }, { digest: '', reasons: ['wait for preparation and testing jobs to finish'] }] } },
    });
    await p.ui.refresh();
    p.ui.setView('profiles');
    const button = p.button('Delete');
    assert.ok(button?.onclick);
    await button.onclick({ currentTarget: button });
    const body = p.$('decision-body').textContent;
    assert.match(body, /retained for rollback/i);
    assert.match(body, /wait for preparation and testing jobs to finish/i);
    if (assigned) assert.match(body, /assigned to Overhead/i);
    assert.deepEqual(p.$('decision-body').buttons().map(b => b.textContent), ['Close']);
    assert.deepEqual(p.calls.filter(c => c.path === 'cleanup/review').map(c => c.body), [{ digests: [digest] }]);
    assert.ok(!p.paths().includes('execute'));
  });
}

it('hide retires an in-flight viewer once, and a visible restored page acquires fresh frames', async () => {
  let reply: (r: Response) => void = () => {};
  const p = panel({ status: () => statusOf([A, B]), frames: () => new Promise<Response>(resolve => { reply = resolve; }) });
  await p.ui.refresh();
  const first = p.ui.requestFrames();
  p.doc.hidden = true; p.doc.dispatch('visibilitychange');
  assert.deepEqual(p.calls.at(-1), { path: 'panel/release', body: { viewer: p.ui.state().viewer, seq: 2 }, keepalive: true });
  reply(Response.json({ frames: { [A]: envelope(A, 10) } }));
  await first;
  assert.equal(p.ui.state().frames.size, 0, 'a delayed response must not repaint');
  assert.deepEqual([...p.ui.visibleCameras()], []);
  p.fire('pagehide');
  p.doc.hidden = false; p.doc.dispatch('visibilitychange');
  await p.ui.requestFrames();
  assert.deepEqual(p.paths(), ['panel/status', 'panel/frames', 'panel/release']);
  p.fire('pageshow', { persisted: true });
  const restored = p.ui.requestFrames();
  assert.deepEqual(p.calls.at(-1)?.body, { viewer: p.ui.state().viewer, seq: 3, slots: [A, B], visible: [A, B] });
  reply(Response.json({ frames: { [A]: envelope(A, 20) } }));
  await restored;
  assert.equal(p.ui.state().frames.get(A).time, 20);
  p.fire('pagehide');
  assert.equal(p.calls.at(-1)?.keepalive, true);
  assert.equal(p.calls.at(-1)?.body.seq, 4);
});

it('two pages are independent viewers', async () => {
  const one = panel(), two = panel();
  assert.notEqual(one.ui.state().viewer, two.ui.state().viewer);
});

it('frames from a superseded request, another camera or an older time are discarded', async () => {
  let respond: (value: Response) => void = () => {};
  let first = true;
  const p = panel({ status: () => statusOf([A, B]), frames: () => {
    if (first) { first = false; return new Promise<Response>((resolve) => { respond = resolve; }); }
    return Response.json({ frames: { [A]: envelope(B, 10), [B]: envelope(B, 20) } });
  } });
  await p.ui.refresh();
  const old = p.ui.requestFrames();
  await p.ui.assign(0, C);
  respond(Response.json({ frames: { [A]: envelope(A, 99) } }));
  await old;
  assert.equal(p.ui.state().frames.has(A), false);
  assert.equal(p.ui.state().frames.has(B), true);
  assert.equal(p.ui.state().frames.get(B).time, 20);
  const stale = panel({ status: () => statusOf([A, null]), frames: () => Response.json({ frames: { [A]: envelope(A, 5) } }) });
  await stale.ui.refresh(); await stale.ui.requestFrames();
  stale.ui.state().frames.get(A).time = 50;
  await stale.ui.requestFrames();
  assert.equal(stale.ui.state().frames.get(A).time, 50);
});

it('frames are shown whole with their own aspect ratio and the old image is released', async () => {
  let time = 1;
  const p = panel({ frames: () => Response.json({ frames: { [A]: envelope(A, time++) } }) });
  await p.ui.refresh();
  await p.ui.requestFrames(); p.ui.render();
  const img = p.$('tiles').querySelector('img')!;
  assert.equal(img.width, 720); assert.equal(img.height, 1280);
  assert.equal(img.src, 'blob:frame-1');
  await p.ui.requestFrames(); p.ui.render();
  assert.equal(p.$('tiles').querySelector('img'), img, 'the image updates in place');
  assert.equal(img.src, 'blob:frame-2');
  assert.deepEqual(p.revoked, ['blob:frame-1']);
  const signal = p.$('tiles').querySelectorAll('span').find((s) => s.className === 'signal live');
  assert.equal(signal?.textContent, 'Live');
});

it('the tile picker reviews and applies the format for only that camera', async () => {
  const p = panel({ status: () => statusOf([A, B]) });
  await p.ui.refresh();
  const format = (id: string) => {
    p.ui.showFormat(id);
    return p.$('decision-body').querySelector('select');
  };
  const selected = format(A)!;
  assert.deepEqual(selected.children.map(o => o.value), ['', choice('3'), choice('4')]);
  assert.equal(p.paths().includes('panel/format'), false);
  selected.value = choice('4'); selected.onchange!();
  await p.$('decision-body').querySelector('button.primary')!.onclick!();
  const idle = format(B)!;
  assert.deepEqual(idle.children.map(o => o.value), ['', choice('1'), choice('2')]);
  idle.value = choice('2'); idle.onchange!();
  await p.$('decision-body').querySelector('button.primary')!.onclick!();
  assert.deepEqual(p.calls.filter(c => c.path === 'panel/format').map(c => c.body), [
    { camera: A, choice: choice('4'), previous: choice('r') }, { camera: B, choice: choice('2') },
  ]);
  assert.equal(format(C), undefined);
  assert.match(p.$('decision-body').textContent, /Format locked while recording/);
});

it('the tile format picker exposes all 95 modes and locks restarts without recording status', async () => {
  const choices = Array.from({ length: 95 }, (_, index) => ({
    id: index.toString(16).padStart(64, '0'), label: 'Mode ' + index,
  }));
  const p = panel({ status: () => statusOf([A, B]) });
  p.setStatus(() => ({ slots: [A, B], cameras: [
    { id: A, name: 'Camera A', capture: live({ choices }) },
    { id: B, name: 'Camera B', capture: live({ choices, recording: undefined }) },
  ] }));
  await p.ui.refresh();
  p.ui.showFormat(A);
  assert.equal(p.$('decision-body').querySelector('select')?.children.length, 96);
  assert.equal(p.$('decision-body').querySelector('select')?.children.at(-1)?.value, choices[94].id);
  p.ui.showFormat(B);
  assert.equal(p.$('decision-body').querySelector('select'), undefined);
  assert.deepEqual(p.paths(), ['panel/status']);
});

it('an expired link stops every timer; an unreachable service is shown and retried', async () => {
  const p = panel({ status: () => Response.json({ error: 'Open the live view from the ThorVision panel again.' }, { status: 401 }) as never });
  await p.ui.refresh();
  assert.equal(p.$('health').textContent, 'Link expired');
  assert.equal(p.ui.state().stopped, true);
  assert.equal(p.$('error').textContent, 'Open the live view from the ThorVision panel again.');
  assert.deepEqual([...p.ui.visibleCameras()], []);
  const down = panel({ status: () => Response.json({ error: 'device unreachable' }, { status: 502 }) as never });
  await down.ui.refresh();
  assert.equal(down.$('health').textContent, 'Offline');
  assert.equal(down.ui.state().stopped, false);
  assert.equal(down.$('error').textContent, 'device unreachable');
});

it('pages stay CSP-clean and the legacy authoring page links back to the grid', () => {
  for (const page of [html, legacyHtml]) {
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(page), 'no inline scripts');
    assert.ok(!/\sstyle=|<style/.test(page), 'no inline styles');
    assert.ok(!/\son[a-z]+=/.test(page), 'no inline handlers');
  }
  assert.match(html, /<script defer src="\/cameras\.js"><\/script>/);
  assert.doesNotMatch(html, /href="\/single"|Troubleshooting|Open test and recovery tools/);
  assert.match(legacyHtml, /<a href="\/">Camera previews<\/a>/);
  assert.ok(!/Webcam gadget|Portrait demo|test pattern/.test(readFileSync(new URL('../../control-ui/cameras.js', import.meta.url), 'utf8')),
    'no simulated prototype cameras ship in the real panel');
});

// --- Shared prompt editor -------------------------------------------------------
const STARTER_LABELS = ['Track the animal', 'Recognise behaviours', 'Count zone entries'];
const exampleButtons = (p: ReturnType<typeof panel>) => p.$('examples-list').buttons().slice(1);
const starterSource = runInNewContext(starters + '; FrameLabStarters', { navigator: {}, document: {} }) as { STARTERS: string[][] };

it('the prompt uses the same starter catalog and draft in both views', async () => {
  const p = panel();
  await p.ui.loadExamples();
  assert.deepEqual(exampleButtons(p).map(b => b.textContent), STARTER_LABELS);
  assert.ok(!p.$('grid-prompt').open);
  assert.match(html, /<summary><span class="show-prompts">Show analysis prompts<\/span>/);
  p.ui.setView('profiles');
  assert.equal(p.$('prompt-content').parentNode, p.$('profile-prompt'));
  await exampleButtons(p)[0].onclick!();
  assert.equal(p.$('prompt-text').value, starterSource.STARTERS[0][1]);
  assert.equal(p.$('prompt-copy').disabled, true);
  assert.equal(p.doc.activeElement, p.$('analysis-camera'));
  assert.deepEqual(p.paths(), ['demo']);
  p.ui.setView('grid');
  assert.equal(p.$('prompt-content').parentNode, p.$('grid-prompt'));
  assert.equal(p.$('prompt-text').value, starterSource.STARTERS[0][1]);
  assert.ok(!p.$('grid-prompt').open);
});

it('a preview becomes the prompt camera only through the explicit chooser', async () => {
  const p = panel({ status: () => statusOf([A, B]) });
  await p.ui.loadExamples();
  await p.ui.refresh();
  const picker = p.$('analysis-camera');
  assert.equal(picker.value, '');
  await exampleButtons(p)[2].onclick!();
  assert.deepEqual(p.copied, []);
  assert.match(p.$('prompt-hint').textContent, /Choose the camera/);
  picker.value = B; await picker.onchange!();
  assert.equal(p.$('tile-1').querySelector('.analysis-badge')?.textContent, 'Camera for Agent prompt');
  assert.match(p.$('prompt-copy').textContent, /Industrial Camera/);
  await p.$('prompt-copy').onclick!();
  assert.match(p.copied[0], /^Use Industrial Camera to prepare and test this FrameLab analysis\./);
  assert.match(p.$('examples-status').textContent, /Copied\. Not yet recorded as submitted\./);
  assert.deepEqual(p.calls.filter(c => c.body), [{ path: 'camera', body: { camera: B } }]);
  assert.deepEqual(p.ui.state().slots, [A, B]);
});

it('copies only the prompt camera’s saved boundary and requests review for an incompatible format', async () => {
  const circle = { kind: 'circle', source: [800, 400], center: [0.5, 0.5], radiusX: 0.125, radiusY: 0.25 };
  const snapshot = statusOf([A, B]);
  const status = (review: boolean) => ({ ...snapshot, cameras: snapshot.cameras.map(camera =>
    camera.id === A ? { ...camera, region: circle, regionNeedsReview: review } : camera) });
  const p = panel({ status: () => status(false) });
  await p.ui.refresh(); await p.ui.loadExamples();
  await exampleButtons(p)[0].onclick!();
  const picker = p.$('analysis-camera');
  picker.value = A; await picker.onchange!(); await p.$('prompt-copy').onclick!();
  assert.deepEqual(JSON.parse(p.copied[0].split('\n').at(-1)!), { camera: A, region: circle });
  picker.value = B; await picker.onchange!(); await p.$('prompt-copy').onclick!();
  assert.doesNotMatch(p.copied[1], /Saved camera region|radiusX/);
  p.setStatus(() => status(true));
  picker.value = A; await picker.onchange!(); await p.$('prompt-copy').onclick!();
  assert.match(p.copied[2], /review the saved region/);
  assert.doesNotMatch(p.copied[2], /radiusX/);
});

it('includes the identical saved boundary in the native Use in chat action', async () => {
  const { createAnalysisPanel } = await import(new URL('../../plugins/thorvision-framelab/hooks/analysis-panel.js', import.meta.url).href);
  const camera = { id: A, name: 'AIO: Overhead', region: { kind: 'circle', center: [0.5, 0.5],
    source: [800, 400], radiusX: 0.125, radiusY: 0.25 }, regionNeedsReview: false };
  const grid = { cameras: [camera], slots: [A], status: { analysisCamera: A }, camera: () => camera };
  const buttons = new Map<string, () => void>();
  let suggestion = '';
  const ctx = { text() {}, row() {}, card() {}, Select() {}, redraw() {},
    Button: (button: { key: string; onPress: () => void }) => buttons.set(button.key, button.onPress),
    suggest: (text: string) => { suggestion = text; } };
  const native = createAnalysisPanel(() => {}, grid, () => []);
  native.picker(ctx, false); buttons.get('new-analysis-prompt')!();
  native.picker(ctx, false); buttons.get('send-draft-to-agent')!();
  assert.deepEqual(JSON.parse(suggestion.split('\n').at(-1)!), { camera: A, region: camera.region });
  camera.regionNeedsReview = true;
  native.picker(ctx, false); buttons.get('send-draft-to-agent')!();
  assert.match(suggestion, /review the saved region/);
  assert.doesNotMatch(suggestion, /radiusX/);
});

it('a denied clipboard shows the targeted request for copying by hand', async () => {
  const p = panel({ status: () => ({ ...statusOf(), analysisCamera: A }),
    clipboard: async () => { throw new Error('denied'); }, copyCommand: false });
  await p.ui.loadExamples(); await p.ui.refresh();
  await exampleButtons(p)[1].onclick!();
  await p.$('prompt-copy').onclick!();
  assert.equal(p.$('examples-fallback').hidden, false);
  assert.ok(p.$('examples-copy').value.endsWith(starterSource.STARTERS[1][1]));
  assert.equal(p.doc.activeElement, p.$('examples-copy'));
});

it('the demo edition offers only the bundled recipe starters', async () => {
  const demo = { options: [{ label: 'Detect a person', prompt: 'Detect a person in view.' }, { label: 'Count entries in three zones', prompt: 'Count entries in three zones.' }] };
  const p = panel({ demo });
  await p.ui.loadExamples();
  assert.deepEqual(exampleButtons(p).map(b => b.textContent), demo.options.map(o => o.label));
  await exampleButtons(p)[0].onclick!();
  assert.equal(p.$('prompt-text').value, demo.options[0].prompt);
  assert.deepEqual(p.copied, []);
});

it('an unreadable starter catalog is retried a bounded number of times', async () => {
  const p = panel({ demo: 'fail' });
  await p.ui.loadExamples();
  for (let i = 0; i < 6 && p.timers.length; i++) await p.timers.shift()!();
  assert.equal(p.calls.filter(c => c.path === 'demo').length, 4);
  assert.deepEqual(exampleButtons(p), []);
  assert.equal(p.timers.length, 0);
});

it('the grid and profiles show actionable clock warnings only', async () => {
  const p = panel({ status: () => ({ ...statusOf(), readiness: { message: '2 analysis slots · Device time synchronized' } }) });
  await p.ui.refresh();
  assert.equal(p.$('device-readiness').hidden, true);
  assert.equal(p.$('device-readiness').textContent, '');
  const warning = 'Device time is not synchronized.';
  p.setStatus(() => ({ ...statusOf(), readiness: { message: '2 analysis slots · ' + warning, warning } }));
  await p.ui.refresh();
  assert.equal(p.$('device-readiness').hidden, false);
  assert.equal(p.$('device-readiness').textContent, warning);
  p.ui.setView('profiles');
  assert.equal(p.$('device-readiness').textContent, warning);
});

it('identifies each same-name camera in browser and native handoffs without any region', async () => {
  const cameras = [A, B, C].map(id => ({ id, name: 'AIO: Industrial Camera', capture: live() }));
  const p = panel({ status: () => ({ slots: [A, B], cameras }) });
  await p.ui.loadExamples(); await p.ui.refresh();
  await exampleButtons(p)[0].onclick!();
  const raw = p.$('prompt-text').value;
  const { createAnalysisPanel } = await import(new URL('../../plugins/thorvision-framelab/hooks/analysis-panel.js', import.meta.url).href);
  const grid = { cameras, slots: [A, B], status: { analysisCamera: A }, camera: (id: string) => cameras.find(c => c.id === id) };
  const buttons = new Map<string, { label: string; onPress(): void }>();
  let suggested = '';
  const native = createAnalysisPanel(() => {}, grid, () => []);
  const ctx = { text() {}, row() {}, card() {}, Select() {}, redraw() {},
    Button: (button: { key: string; label: string; onPress(): void }) => buttons.set(button.key, button),
    suggest: (text: string) => { suggested = text; } };
  native.picker(ctx, false); buttons.get('new-analysis-prompt')!.onPress();
  const decoder = runInNewContext(starters + '; FrameLabStarters.draftFromSubmission');
  for (const [index, id] of [A, B, C].entries()) {
    const picker = p.$('analysis-camera'); picker.value = id; await picker.onchange!();
    const preview = index < 2 ? 'Preview ' + (index + 1) + ' · ' : '';
    const label = preview + 'Industrial Camera · ID ' + JSON.stringify(id);
    assert.equal(p.$('prompt-copy').textContent, 'Copy for the Agent · ' + label);
    await p.$('prompt-copy').onclick!();
    const copied = p.copied.at(-1)!;
    const firstLine = 'Use camera ' + JSON.stringify(id) + ' (' + preview + 'Industrial Camera) to prepare and test this FrameLab analysis.';
    assert.equal(copied.split('\n')[0], firstLine);
    assert.equal(decoder(copied), raw);
    assert.equal(p.$('prompt-text').value, raw);
    grid.status.analysisCamera = id; native.picker(ctx, false);
    const send = buttons.get('send-draft-to-agent')!;
    assert.equal(send.label, 'Use in chat · ' + label);
    send.onPress(); assert.equal(suggested.split('\n')[0], firstLine);
  }
});

it('shows zoom only with a usable saved area, crops by camera, and resets on stale or incompatible data', async () => {
  const source = [1280, 720], region = { kind: 'polygon', source, points: [[.25,.25],[.75,.25],[.75,.5],[.25,.5]] };
  let time = 0, review = false, hasArea = false;
  const p = panel({
    status: () => ({ slots: [A,B], cameras: [A,B].map(id => ({ id, name: id, capture: live(), region: hasArea ? region : null, regionNeedsReview: review })) }),
    frames: () => { time++; return Response.json({ frames: Object.fromEntries([A,B].map(id => [id, envelope(id,time,{ width:640,height:360,source })])) }); },
  });
  await p.ui.refresh(); await p.ui.requestFrames(); p.ui.render();
  assert.equal(p.doc.getElementById('region-zoom-0'), undefined);
  assert.equal(p.doc.getElementById('region-zoom-1'), undefined);
  hasArea = true;
  await p.ui.refresh();
  p.$('region-zoom-0').onclick!();
  assert.equal(p.$('region-zoom-0').getAttribute('aria-pressed'), 'true');
  assert.equal(p.doc.activeElement, p.$('region-zoom-0'));
  assert.equal(p.$('region-zoom-1').getAttribute('aria-pressed'), 'false');
  const crop = p.$('tile-0').querySelector('.area-zoom-window')!, img = crop.querySelector('img')!;
  assert.equal(img.style.width, '200%'); assert.equal(img.style.height, '400%');
  assert.equal(img.style.left, '-50%'); assert.equal(img.style.top, '-100%');
  assert.equal(crop.querySelector('canvas'), undefined);
  assert.equal(crop.querySelector('polygon')?.getAttribute('vector-effect'), 'non-scaling-stroke');
  const previous = img.src;
  await p.ui.requestFrames(); p.ui.render();
  assert.equal(crop, p.$('tile-0').querySelector('.area-zoom-window'));
  assert.equal(img, p.$('tile-0').querySelector('img')); assert.notEqual(img.src, previous);
  p.ui.focusSlot(0); assert.equal(p.$('region-zoom-0').textContent, 'Full frame');
  p.ui.state().frames.get(A).shownAt = 0; p.ui.render();
  assert.equal(p.doc.getElementById('region-zoom-0'), undefined);
  assert.equal(p.$('tile-0').querySelector('.area-zoom-window'), undefined);
  await p.ui.requestFrames(); p.ui.render(); assert.equal(p.$('region-zoom-0').getAttribute('aria-pressed'), 'false');
  p.$('region-zoom-0').onclick!(); review = true; await p.ui.refresh();
  assert.equal(p.doc.getElementById('region-zoom-0'), undefined);
  assert.equal(p.$('tile-0').querySelector('.area-zoom-window'), undefined);
  review = false; hasArea = false; await p.ui.refresh();
  assert.equal(p.doc.getElementById('region-zoom-0'), undefined);
  assert.ok(p.calls.every(call => !['panel/region','panel/format','panel/select','camera'].includes(call.path)));
});

it('fits the full saved bounds for circles and concave polygons independently of their source aspect', () => {
  const bounds = runInNewContext(regions + '; FrameLabRegions.cropBounds');
  const expected = {left:.125,top:.25,width:.5,height:.25};
  assert.equal(JSON.stringify(bounds({kind:'circle',center:[.375,.375],radiusX:.25,radiusY:.125})),JSON.stringify(expected));
  assert.equal(JSON.stringify(bounds({kind:'polygon',points:[[.125,.25],[.625,.5],[.3,.45],[.125,.5]]})),JSON.stringify(expected));
  assert.equal(bounds({kind:'polygon',points:[[1,1],[1,1],[1,1]]}),null);
  assert.equal(bounds({kind:'circle',center:[.5,.5],radiusX:NaN,radiusY:.5}),null);
});

it('locks the area of a camera while an analysis is assigned to it', async () => {
  const digest = choice('a');
  const p = panel({
    status: () => ({ slots: [A, B], cameras: [A, B].map(id => ({ id, name: id, capture: live(), region: null, regionNeedsReview: false })) }),
    frames: () => Response.json({ frames: Object.fromEntries([A, B].map(id => [id, envelope(id, 1, { width: 640, height: 360, source: [1280, 720] })])) }),
    profiles: { profiles: [{ digest, number: 1, name: 'Tracking', ready: true }],
      cameras: [{ id: A, name: A, discovered: true, digest, state: 'running' }, { id: B, name: B, discovered: true }], busy: false },
  });
  await p.ui.refresh(); await p.ui.requestFrames(); p.ui.render();
  const locked = p.$('region-open-0'), free = p.$('region-open-1');
  assert.equal(locked.textContent, 'Area locked');
  assert.equal(locked.disabled, true);
  assert.match((locked as unknown as { title: string }).title, /Stop the analysis on this camera to change its area/);
  assert.equal(free.textContent, 'Draw area');
  assert.equal(free.disabled, false);
});
