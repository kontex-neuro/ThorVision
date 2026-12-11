import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

const starters = readFileSync(new URL('../../control-ui/starters.js', import.meta.url), 'utf8');
const source = starters + readFileSync(new URL('../../control-ui/app.js', import.meta.url), 'utf8').replace(/pollStatus\(\); pollFrame\(\);\s*$/, '');
const a = '/dev/v4l/by-path/a', b = '/dev/v4l/by-path/b';
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');

function setup(uuid = true) {
  const calls: { path: string; body: any; init: any }[] = [];
  const listeners: Record<string, () => void> = {}, winListeners: Record<string, () => void> = {};
  const elements: Record<string, any> = {};
  const element = (id: string) => elements[id] ??= new Proxy({ hidden: false, textContent: '', value: '', removeAttribute() {}, replaceChildren() {}, append() {}, closest: () => null, querySelector: () => ({ childElementCount: 0 }), querySelectorAll: () => [], classList: { toggle() {}, add() {}, remove() {} }, style: {} } as any, { get: (t, k) => k in t ? t[k] : () => undefined, set: (t, k, v) => { t[k] = v; return true; } });
  const doc: any = { hidden: false, body: { dataset: {} }, getElementById: element, createElement: () => ({ append() {} }),
    addEventListener: (n: string, f: () => void) => { listeners[n] = f; } };
  let reply: (camera: string) => Response = (camera) => Response.json({ frames: { [camera]: { camera, jpeg: 'data:image/jpeg;base64,' + jpeg, width: 1, height: 1, receivedAt: Date.now(), sequence: 1, kind: 'raw' } } });
  let hold: Promise<void> | undefined;
  const ctx: any = { Option: class { constructor(public text: string, public value: string) {} }, URLSearchParams, AbortSignal, Blob, atob, setTimeout: () => 0, clearTimeout() {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    location: { search: '', hash: '' }, sessionStorage: { getItem: () => 'tok' }, document: doc,
    addEventListener: (n: string, f: () => void) => { winListeners[n] = f; },
    crypto: uuid ? { randomUUID: () => 'uuid-1' } : undefined,
    fetch: async (path: string, init: any) => {
      const body = init.body && JSON.parse(init.body); calls.push({ path, body, init });
      if (hold) await hold;
      if (path === '/api/status') return Response.json({ ...snap(a), packages: [], state: { cameras: {} } });
      return path === '/api/panel/frames' ? reply(body.slots[0]) : Response.json({ ok: true });
    } };
  const ui = runInNewContext(source + '\n({ acceptSnapshot, pollFrame, frameState: () => ({ time: lastFrame, epoch: frameEpoch }) })', ctx);
  const snap = (camera: string) => ({ camera, cameras: [{ id: camera, discovered: true }, { id: a, discovered: true }, { id: b, discovered: true }] });
  return { ui, calls, doc, element, listeners, winListeners, snap, setReply: (r: typeof reply) => { reply = r; }, setHold: (h?: Promise<void>) => { hold = h; } };
}

it('requests frames only after a camera is selected, with one viewer and monotonic seq', async () => {
  const f = setup();
  await f.ui.pollFrame();
  assert.equal(f.calls.length, 0);
  f.ui.acceptSnapshot(f.snap(a));
  await f.ui.pollFrame(); await f.ui.pollFrame();
  assert.deepEqual(f.calls[0].body, { viewer: 'uuid-1', seq: 1, slots: [a, null], visible: [a] });
  assert.equal(f.calls[1].body.seq, 2);
  assert.ok(f.ui.frameState().time > 0);
});

it('falls back to a random viewer id without randomUUID', () => {
  const f = setup(false);
  f.ui.acceptSnapshot(f.snap(a));
  return f.ui.pollFrame().then(() => assert.match(f.calls[0].body.viewer, /^[0-9a-f]{32}$/));
});

it('hidden and pagehide release immediately, stop renewing, and resume on visible/pageshow', async () => {
  const f = setup();
  f.ui.acceptSnapshot(f.snap(a)); await f.ui.pollFrame();
  f.doc.hidden = true; f.listeners.visibilitychange();
  assert.equal(f.calls.at(-1)!.path, '/api/panel/release');
  const n = f.calls.length; await f.ui.pollFrame(); assert.equal(f.calls.length, n);
  f.doc.hidden = false; f.listeners.visibilitychange();
  assert.equal(f.calls.at(-1)!.path, '/api/panel/frames');
  f.winListeners.pagehide();
  const last = f.calls.at(-1)!;
  assert.equal(last.path, '/api/panel/release'); assert.equal(last.init.keepalive, true);
  assert.equal(last.init.headers.Authorization, 'Bearer tok');
  assert.ok(last.body.seq > 2);
  const m = f.calls.length; await f.ui.pollFrame(); assert.equal(f.calls.length, m);
  f.winListeners.pageshow();
  assert.equal(f.calls.at(-1)!.path, '/api/panel/frames');
});

it('a response arriving after hidden does not repaint', async () => {
  const f = setup();
  f.ui.acceptSnapshot(f.snap(a));
  let go: () => void = () => {}; f.setHold(new Promise<void>((r) => { go = r; }));
  const p = f.ui.pollFrame();
  f.doc.hidden = true; f.listeners.visibilitychange(); go(); await p;
  assert.equal(f.ui.frameState().time, 0);
});

it('camera change releases the old camera and rejects its late frame', async () => {
  const f = setup();
  f.ui.acceptSnapshot(f.snap(a)); await f.ui.pollFrame();
  f.ui.acceptSnapshot(f.snap(b));
  assert.equal(f.calls.at(-1)!.path, '/api/panel/release');
  assert.equal(f.ui.frameState().time, 0);
  await f.ui.pollFrame();
  assert.deepEqual(f.calls.at(-1)!.body.slots, [b, null]);
  f.ui.acceptSnapshot({ camera: '', cameras: [] });
  assert.equal(f.calls.at(-1)!.path, '/api/panel/release');
});

it('a stale sequence is ignored', async () => {
  const f = setup();
  f.ui.acceptSnapshot(f.snap(a)); await f.ui.pollFrame();
  const t = f.ui.frameState().time;
  f.setReply((c) => Response.json({ frames: { [c]: { camera: c, jpeg, receivedAt: t + 10, sequence: 1 } } }));
  await f.ui.pollFrame();
  assert.equal(f.ui.frameState().time, t);
});

it('camera onchange posts the chosen id even though act() re-renders first', async () => {
  const f = setup();
  f.ui.acceptSnapshot({ ...f.snap(a), state: { cameras: {} }, packages: [], busy: false, authoring: false });
  const select = f.element('camera');
  select.value = b;
  await f.element('camera').onchange();
  const post = f.calls.find((c) => c.path === '/api/camera');
  assert.deepEqual(post?.body, { camera: b });
});
