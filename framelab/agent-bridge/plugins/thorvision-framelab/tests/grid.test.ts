import { expect, test } from 'claude-code/testing';
// @ts-ignore plain JS module
import { boundedSelect, createNativeGrid, formatBlock, stateLabel, escapeGrid } from '../hooks/camera-panel.js';

test('both 95-format catalogs keep the active resolution and allow independent, review-only browsing', async () => {
  const pages = new Map(), chosen: string[] = [];
  const ctx = { Select: (props: any) => {
    expect(props.options.length <= 64).toBe(true);
    expect(props.options.some((o: any) => o.value === props.value)).toBe(true);
    return props;
  }, column: (nodes: any[]) => nodes, redraw: () => {} };
  const options = Array.from({ length: 95 }, (_, i) => ({ value: String(i), label: String(i + 1) + ' fps' }));
  const groups = new Map(options.map((option, i) => [option.value, i < 40 ? '640 × 480' : '1280 × 720']));
  const draw = (slot: number) => boundedSelect(ctx, pages, { key: 'format-' + slot,
    label: 'Format', value: '5', options, onSelect: (choice: string) => chosen.push(choice) }, groups);
  const [nav, original] = draw(0);
  expect(nav.options.map((o: any) => o.label)).toEqual(['640 × 480', '1280 × 720']);
  expect(original.value).toBe('5');
  nav.onSelect(nav.options[1].value);
  const [, formats] = draw(0);
  formats.onSelect(formats.value); // the prompt on a page without the active choice
  expect(chosen).toEqual([]);
  formats.onSelect(formats.options[formats.options.length - 1].value);
  expect(chosen).toEqual(['94']);
  expect(draw(1)[1].value).toBe('5');
});

test('a single resolution with 95 modes and a catalog with over 64 resolutions remain navigable', async () => {
  const pages = new Map(), chosen: string[] = [];
  const ctx = { Select: (p: any) => { expect(p.options.length <= 64).toBe(true); return p; },
    Button: (p: any) => p, column: (n: any[]) => n, row: (n: any[]) => n, text: (s: string) => s, redraw: () => {} };
  const options = Array.from({ length: 95 }, (_, i) => ({ value: String(i), label: String(i) }));
  const props = { key: 'fmt', label: 'Format', options, value: '0', onSelect: (id: string) => chosen.push(id) };
  const draw = (groups: Map<string, string>) => boundedSelect(ctx, pages, props, groups);
  const one = new Map(options.map(o => [o.value, '640 × 480']));
  const [nav] = draw(one);
  nav.onSelect(nav.options[1].value);
  const [, modes] = draw(one);
  modes.onSelect(modes.options[1].value);
  modes.onSelect(modes.options[modes.options.length - 1].value);
  expect(chosen).toEqual(['63', '94']);
  pages.clear();
  const many = new Map(options.map(o => [o.value, o.value + ' px']));
  for (let i = 0; i < 94; i++) draw(many)[0].find((p: any) => p.key === 'fmt-next').onPress();
  const [last, values] = draw(many);
  expect(last.some((p: any) => p.key === 'fmt-next')).toBe(false);
  values.onSelect('94');
  expect(chosen).toEqual(['63', '94', '94']);
});

const choices = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
const cam = (id: string, capture: object) => ({ id, name: id, capture: { choices, ...capture } });
function fake(status: any, calls: any[] = [], fail: Record<string, Error> = {}) {
  return async (path: string, body?: any) => {
    calls.push({ path, body });
    if (fail[path]) throw fail[path];
    if (path === 'panel/status') return status;
    if (path === 'panel/slots') return { slots: body.slots };
    return {};
  };
}

test('capture state mapping', async () => {
  expect(stateLabel({ state: 'available' })).toBe('Idle');
  expect(formatBlock({ state: 'available' })).toBe('');
  expect(formatBlock({ state: 'live', recording: false, current: { revision: 'r' } })).toBe('');
  expect(formatBlock({ state: 'live', current: { revision: 'r' } })).toContain('unknown');
  expect(formatBlock({ state: 'active', recording: true, current: { revision: 'r' } })).toContain('Recording');
  expect(formatBlock({ state: 'live', recording: false })).toContain('read');
  for (const state of ['waiting', 'fault', 'unavailable']) expect(formatBlock({ state })).not.toBe('');
});

test('idle draft without revision survives refresh and confirms without previous', async () => {
  const status = { cameras: [cam('c1', { state: 'available' })], slots: ['c1', null] };
  const calls: any[] = [];
  const api = fake(status, calls), g = createNativeGrid('v');
  await g.refresh(api);
  g.draftFormat('c1', 'b');
  expect(g.drafts.get('c1')?.revision).toBeUndefined();
  await g.refresh(api);
  expect(g.drafts.has('c1')).toBe(true);
  await g.confirmFormat(api, 'c1');
  expect(calls.find(c => c.path === 'panel/format').body).toEqual({ camera: 'c1', choice: 'b' });
});

test('active draft needs revision, known-false recording, and drops when changed', async () => {
  const status: any = { cameras: [cam('c1', { state: 'live', recording: false, current: { revision: 'r1' } })], slots: ['c1', null] };
  const calls: any[] = [];
  const api = fake(status, calls), g = createNativeGrid('v');
  await g.refresh(api);
  g.draftFormat('c1', 'b');
  await g.confirmFormat(api, 'c1');
  expect(calls.find(c => c.path === 'panel/format').body).toEqual({ camera: 'c1', choice: 'b', previous: 'r1' });
  g.draftFormat('c1', 'a');
  status.cameras[0].capture.current.revision = 'r2';
  await g.refresh(api);
  expect(g.drafts.has('c1')).toBe(false);
  status.cameras[0].capture.recording = undefined;
  g.draftFormat('c1', 'a');
  expect(g.drafts.has('c1')).toBe(false);
});

test('slots seed once and later status never adopts other slots', async () => {
  const status: any = { cameras: [cam('c1', { state: 'available' })], slots: ['gone', 'c1'] };
  const api = fake(status), g = createNativeGrid('v');
  await g.refresh(api);
  expect(g.slots).toEqual(['gone', 'c1']);
  status.slots = [null, null];
  await g.refresh(api);
  expect(g.slots).toEqual(['gone', 'c1']);
  const bad = createNativeGrid('v2');
  await bad.refresh(fake({ cameras: [], discoveryError: 'x', slots: ['c1', null] }));
  expect(bad.initialized).toBe(false);
  expect(bad.slots).toEqual([null, null]);
});

test('rapid assignments serialize, latest wins; failed select leaves layout', async () => {
  const status = { cameras: [cam('c1', { state: 'available' }), cam('c2', { state: 'live' }), cam('c3', { state: 'available' })], slots: [null, null] };
  const calls: any[] = [];
  const g = createNativeGrid('v');
  await g.refresh(fake(status, calls));
  const api = fake(status, calls);
  await Promise.all([g.assign(api, 0, 'c1'), g.assign(api, 0, 'c2')]);
  expect(g.slots).toEqual(['c2', null]);
  const failing = fake(status, calls, { 'panel/select': new Error('boom') });
  await g.assign(failing, 1, 'c3');
  expect(g.slots).toEqual(['c2', null]);
  expect(g.error).toContain('Layout not changed');
  expect(g.error).not.toMatch(/retry|success/i);
});

test('format drafts rejected while an action is pending; escape leaves focus', async () => {
  const status = { cameras: [cam('c1', { state: 'available' })], slots: ['c1', null] };
  const g = createNativeGrid('v');
  await g.refresh(fake(status));
  g.working = 'Starting camera…';
  g.draftFormat('c1', 'b');
  expect(g.drafts.size).toBe(0);
  g.working = '';
  g.focus = 0;
  expect(escapeGrid(g)).toBe(true);
  expect(g.focus).toBeNull();
});

test('active-reviewed draft is dropped when capture goes idle and never saves', async () => {
  expect(formatBlock({ state: 'available' }, 'r1')).not.toBe('');
  const status: any = { cameras: [cam('c1', { state: 'live', recording: false, current: { revision: 'r1' } })], slots: ['c1', null] };
  const calls: any[] = [];
  const api = fake(status, calls), g = createNativeGrid('v');
  await g.refresh(api);
  g.draftFormat('c1', 'b');
  expect(g.drafts.get('c1')?.revision).toBe('r1');
  // Goes idle without a refresh in between: confirmation must not send anything.
  status.cameras[0].capture = { choices, state: 'available' };
  await g.confirmFormat(api, 'c1');
  expect(calls.some(c => c.path === 'panel/format')).toBe(false);
  expect(g.drafts.has('c1')).toBe(false);
  // Same through refresh, then a fresh idle draft survives while idle only.
  const g2 = createNativeGrid('v2');
  status.cameras[0].capture = { choices, state: 'live', recording: false, current: { revision: 'r1' } };
  await g2.refresh(api);
  g2.draftFormat('c1', 'b');
  status.cameras[0].capture = { choices, state: 'available' };
  await g2.refresh(api);
  expect(g2.drafts.has('c1')).toBe(false);
  g2.draftFormat('c1', 'b');
  await g2.refresh(api);
  expect(g2.drafts.has('c1')).toBe(true);
});

const jpeg = 'AAAA';
const frame = (camera: string, receivedAt: number, extra: object = {}) =>
  ({ camera, kind: 'jpeg', width: 640, height: 480, jpeg, receivedAt, sequence: 1, ...extra });
function framesApi(status: any, reply: () => Promise<any> | any, calls: any[] = []) {
  return async (path: string, body?: any) => {
    calls.push({ path, body });
    if (path === 'panel/status') return status;
    if (path === 'panel/frames') return reply();
    return {};
  };
}
const ready = async () => {
  const status = { cameras: [cam('c1', { state: 'live' }), cam('c2', { state: 'live' })], slots: ['c1', 'c2'] };
  const g = createNativeGrid('v');
  await g.refresh(framesApi(status, () => ({})));
  return g;
};

test('frames are keyed, validated, and older receivedAt is ignored', async () => {
  const g = await ready();
  const now = Date.now();
  await g.frames(framesApi({}, () => ({ frames: { c1: frame('c1', now), c2: frame('c1', now) } })));
  expect(g.frameMap.get('c1').receivedAt).toBe(now);
  expect(g.frameMap.has('c2')).toBe(false);          // mismatched camera
  await g.frames(framesApi({}, () => ({ frames: { c1: frame('c1', now - 1000, { jpeg: 'BBBB' }) } })));
  expect(g.frameMap.get('c1').jpeg).toBe(jpeg);      // older ignored
  await g.frames(framesApi({}, () => ({ frames: { c1: frame('c1', now + 10, { jpeg: 'CCCC' }) } })));
  expect(g.frameMap.get('c1').jpeg).toBe('CCCC');
  for (const bad of [{ width: 0 }, { height: -1 }, { width: NaN }, { width: Infinity }, { width: '640' }, { receivedAt: 0 },
    { receivedAt: NaN }, { receivedAt: '5' }, { jpeg: '' }, { jpeg: '"><script>' }, { jpeg: 5 }]) {
    await g.frames(framesApi({}, () => ({ frames: { c1: frame('c1', now + 20, bad) } })));
    expect(g.frameMap.get('c1').jpeg).toBe('CCCC');  // latest good kept, nothing thrown
  }
  await g.frames(framesApi({}, () => ({ frames: { c1: null } })));
  expect(g.frameMap.has('c1')).toBe(false);
});

test('frame for a camera that is not currently visible is rejected', async () => {
  const g = await ready();
  g.focus = 0;                                       // only c1 visible
  const now = Date.now();
  await g.frames(framesApi({}, () => ({ frames: { c1: frame('c1', now), c2: frame('c2', now) } })));
  expect(g.frameMap.has('c1')).toBe(true);
  expect(g.frameMap.has('c2')).toBe(false);
});

test('delayed replies: dropped after release, stale request, and slot change; current applies', async () => {
  const g = await ready();
  const now = Date.now();
  const late = (value: any) => { let go: any; const p = new Promise(r => { go = () => r(value); }); return { p, go }; };
  const calls: any[] = [];

  const a = late({ frames: { c1: frame('c1', now) } });
  const pa = g.frames(framesApi({}, () => a.p, calls));
  await g.release(framesApi({}, () => ({}), calls));
  a.go(); await pa;
  expect(g.frameMap.size).toBe(0);                   // reply after release is dropped

  const old = late({ frames: { c1: frame('c1', now - 60000, { jpeg: 'BBBB' }) } });   // extremely stale
  const cur = late({ frames: { c1: frame('c1', now, { jpeg: 'CCCC' }) } });
  const p1 = g.frames(framesApi({}, () => old.p, calls));
  const p2 = g.frames(framesApi({}, () => cur.p, calls));
  cur.go(); await p2;
  old.go(); await p1;                                // older request answering last must not win
  expect(g.frameMap.get('c1').jpeg).toBe('CCCC');

  const moved = late({ frames: { c1: frame('c1', now + 5, { jpeg: 'DDDD' }) } });
  const p3 = g.frames(framesApi({}, () => moved.p, calls));
  g.setSlots(['c2', null]);
  moved.go(); await p3;
  expect(g.frameMap.has('c1')).toBe(false);
});
