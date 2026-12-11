import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlWorkbench } from '../control-server.js';
import { DeviceClient } from '../device.js';
import jpeg from 'jpeg-js';
import { NativeThumbnails, nativeJpegLimit } from '../native-thumbnail.js';

const FEATURE = 'camera_source_start_if_idle_v1';
const VGA = { media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' };
const HD = { media_type: 'image/jpeg', format: '', width: 1280, height: 720, framerate: '30/1' };
const choice = (cap: object) => createHash('sha256').update(JSON.stringify(cap)).digest('hex');
type Row = { id: number; stable_id: string; name: string; caps: object[]; srt_port: number | null;
  active_profile: Record<string, unknown> | null; recording_enabled?: boolean };

type TestImage = { width: number; height: number; bytes: Buffer };
const tinyImage: TestImage = { width: 1, height: 1, bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) };
function message(camera: string, sequence: number, image = tinyImage) {
  const header = Buffer.from(JSON.stringify({ camera, kind: 'raw', frame: { camera, epoch: 'e', sequence: String(sequence) },
    width: image.width, height: image.height }));
  const prefix = Buffer.alloc(8);
  prefix.write('TVP1'); prefix.writeUInt32LE(header.length, 4);
  return Buffer.concat([prefix, header, image.bytes]);
}
function send(socket: Duplex, payload: Buffer) {
  if (socket.destroyed || socket.writableEnded) return;
  const header = Buffer.alloc(payload.length < 126 ? 2 : payload.length <= 65535 ? 4 : 10);
  header[0] = 0x82;
  header[1] = header.length === 2 ? payload.length : header.length === 4 ? 126 : 127;
  if (header.length === 4) header.writeUInt16BE(payload.length, 2);
  if (header.length === 10) header.writeBigUInt64BE(BigInt(payload.length), 2);
  socket.write(Buffer.concat([header, payload]));
}
async function until(check: () => boolean | Promise<boolean>, timeout = 2000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) { if (await check()) return; await delay(10); }
  assert.fail('expected transition did not occur');
}
const active = (port: number) => ({ srt_port: port, active_profile: { codec: 'jpeg', width: 640, height: 480, fps_n: 30, fps_d: 1 } });

async function fixture(options: { workspace?: string; holdMs?: number; now?: () => number; catalogMaxAgeMs?: number;
  rows?: Row[]; product?: string; features?: string[]; streaming?: boolean; port?: number; image?: TestImage } = {}) {
  const sockets = new Set<Duplex>(), connections: string[] = [], closed: string[] = [], timers = new Set<ReturnType<typeof setInterval>>();
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on('upgrade', (request, socket) => {
    const key = String(request.headers['sec-websocket-key']);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${
      createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`);
    const camera = decodeURIComponent(request.url?.split('/cameras/')[1]?.split('/preview')[0] ?? '');
    sockets.add(socket); connections.push(camera);
    socket.on('error', () => {});
    socket.on('data', data => { if ((data[0] & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
    let sequence = 0;
    const timer = setInterval(() => { if (options.streaming !== false) send(socket, message(camera, ++sequence, options.image)); }, options.image ? 100 : 15);
    timers.add(timer);
    socket.on('close', () => { clearInterval(timer); timers.delete(timer); sockets.delete(socket); closed.push(camera); });
  });
  await new Promise<void>(done => server.listen(options.port ?? 0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const device = new DeviceClient(`http://127.0.0.1:${port}/framelab`);
  const rows: Row[] = options.rows ?? ['A', 'B', 'C'].map((id, index) => ({ id: index, stable_id: id, name: 'Cam ' + id,
    caps: [HD, VGA], recording_enabled: false, ...active(5000 + index) }));
  const posts: { path: string; body: any }[] = [];
  const env = { product: options.product ?? 'aio', features: options.features ?? [FEATURE], discoveryFails: false, cameraReads: 0 };
  device.cameras = async () => { env.cameraReads++; if (env.discoveryFails) throw new Error('camera service offline'); return structuredClone(rows); };
  device.state = async () => ({ cameras: {} });
  device.packages = async () => ({ packages: [] });
  device.capabilities = async () => ({});
  device.stop = async () => { throw new Error('device stop must never be called'); };
  device.captureApi = async (method, path, body) => {
    if (method === 'GET') return { product_id: env.product, features: env.features };
    posts.push({ path, body });
    const row = rows.find(r => r.stable_id === (body as any).stable_id)!;
    const [width, height] = String((body as any).capability).match(/width=(\d+),height=(\d+)/)!.slice(1).map(Number);
    Object.assign(row, { srt_port: (body as any).port, active_profile: { codec: 'jpeg', width, height, fps_n: 30, fps_d: 1 } });
    return {};
  };
  let preparing = false;
  const panel = new ControlWorkbench({ device, baseUrl: device.url, workspace: options.workspace ?? '', camera: '',
    selectCamera: () => {}, fingerprint: () => '', candidate: () => ({ dirty: false }), isPreparing: () => preparing,
    prepare: async () => ({ content: [] }), finalize: async () => {},
    previewTiming: { initialTimeoutMs: 500, stallTimeoutMs: 500, freshMs: options.image ? 4000 : 1000, retryInitialMs: 30, retryMaxMs: 60 },
    panelTiming: { holdMs: options.holdMs ?? 15000, now: options.now, catalogMaxAgeMs: options.catalogMaxAgeMs } });
  const connection = await panel.start();
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(connection.api + '/api/' + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + connection.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as any };
  };
  const frames = (viewer: string, seq: number, slots: (string | null)[], visible: string[]) =>
    call('panel/frames', { viewer, seq, slots, visible });
  const hub = panel.previewResources;
  return { panel, hub, device, rows, posts, env, connections, closed, call, frames, port, setPreparing: (value: boolean) => { preparing = value; },
    async close() {
      await panel.close();
      for (const timer of timers) clearInterval(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(done => server.close(() => done()));
    } };
}

it('contains a malformed oversized JPEG within its conversion and releases workers on close', async () => {
  const renderer = new NativeThumbnails();
  const header = { camera: 'A', frame: { camera: 'A', epoch: 'E', sequence: '1' }, width: 640, height: 480, kind: 'raw' as const };
  const frame = { jpeg: Buffer.alloc(nativeJpegLimit + 1), header, receivedAt: Date.now(), observedAt: performance.now() };
  try {
    const failed = renderer.image(frame);
    assert.equal(await failed, null);
    const small = await renderer.image({ ...frame, jpeg: tinyImage.bytes });
    assert.equal(small?.jpeg, tinyImage.bytes);
    const closing = renderer.image({ ...frame, jpeg: Buffer.from(frame.jpeg) });
    renderer.close();
    assert.equal(await closing, null);
    assert.equal(await renderer.image({ ...frame, jpeg: tinyImage.bytes }), null);
  } finally { renderer.close(); }
});

it('serves a bounded native JPEG for a large camera frame and the original JPEG to an independent browser', async () => {
  const width = 1280, height = 720;
  const data = Buffer.alloc(width * height * 4);
  let noise = 37;
  for (let i = 0; i < data.length; i++) {
    noise = (Math.imul(noise, 1664525) + 1013904223) >>> 0;
    data[i] = i % 4 === 3 ? 255 : noise >>> 24;
  }
  const bytes = jpeg.encode({ data, width, height }, 80).data;
  assert.ok(bytes.length > nativeJpegLimit);
  const f = await fixture({ image: { width, height, bytes } });
  try {
    const body = { slots: ['A', null], visible: ['A'] };
    let seq = 0;
    await until(async () => {
      const web = (await f.call('panel/frames', { viewer: 'web', seq: ++seq, ...body })).body.frames.A;
      return web && web.jpeg === bytes.toString('base64') && web.width === width && web.height === height;
    });
    const native = (await f.call('panel/frames', { viewer: 'desktop', seq: 1, ...body, nativeThumbnail: true })).body.frames.A;
    assert.equal(native.camera, 'A');
    assert.equal(native.kind, 'raw');
    assert.ok(native.sequence && native.receivedAt > 0);
    const thumbnail = Buffer.from(native.jpeg, 'base64');
    assert.ok(thumbnail.length <= nativeJpegLimit);
    const result = jpeg.decode(thumbnail, { useTArray: true });
    assert.deepEqual([result.width, result.height], [native.width, native.height]);
    assert.ok(Math.abs(result.width / result.height - width / height) < 0.01);
    await f.call('panel/release', { viewer: 'desktop', seq: 2 });
    assert.deepEqual(f.hub.holders('A'), ['panel:web']);
    const remaining = (await f.call('panel/frames', { viewer: 'web', seq: ++seq, ...body })).body.frames.A;
    assert.deepEqual(Buffer.from(remaining.jpeg, 'base64'), bytes);
    assert.equal(f.posts.length, 0);
  } finally { await f.close(); }
});

it('status-only polling never opens capture, a preview socket, or renews an interest', async () => {
  const f = await fixture({ rows: [{ id: 0, stable_id: 'A', name: 'A', caps: [VGA], srt_port: null, active_profile: null, recording_enabled: false },
    { id: 1, stable_id: 'B', name: 'B', caps: [VGA], recording_enabled: false, ...active(5001) }] });
  try {
    for (let i = 0; i < 3; i++) {
      const status = await f.call('panel/status');
      assert.equal(status.status, 200);
      assert.deepEqual(status.body.cameras.map((c: any) => [c.id, c.capture.state, c.capture.recording]),
        [['A', 'available', false], ['B', 'active', false]]);
      await f.call('status'); await f.call('group/status');
    }
    await delay(50);
    assert.deepEqual(f.connections, []);
    assert.equal(f.posts.length, 0);
    assert.equal(f.hub.upstreamCount, 0);
    assert.ok(!f.panel.control.camera, 'panel status does not retarget the agent camera');
  } finally { await f.close(); }
});

it('panel status reports discovery failure so clients can retry, then recovers', async () => {
  const f = await fixture();
  try {
    f.env.discoveryFails = true;
    const failed = await f.call('panel/status');
    assert.equal(failed.status, 200);
    assert.match(failed.body.discoveryError, /offline/);
    assert.deepEqual(failed.body.slots, [null, null]);
    f.env.discoveryFails = false;
    const ok = await f.call('panel/status');
    assert.equal(ok.body.discoveryError, undefined);
    assert.deepEqual(ok.body.slots, ['A', 'B']);
  } finally { await f.close(); }
});

it('first use picks the first two running cameras; remembered slots keep their positions', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'tv-panel-'));
  const rows: Row[] = [{ id: 0, stable_id: 'idle', name: 'Idle', caps: [VGA], srt_port: null, active_profile: null, recording_enabled: false },
    ...['B', 'C', 'D'].map((id, index) => ({ id: index + 1, stable_id: id, name: id, caps: [VGA], recording_enabled: false, ...active(5001 + index) }))];
  const f = await fixture({ workspace, rows });
  try {
    assert.deepEqual((await f.call('panel/status')).body.slots, ['B', 'C']);
    assert.equal((await f.call('panel/slots', { slots: ['D', 'B'] })).status, 200);
    assert.deepEqual((await f.call('panel/status')).body.slots, ['D', 'B']);
    rows.splice(rows.findIndex(r => r.stable_id === 'D'), 1);
    assert.deepEqual((await f.call('panel/status')).body.slots, [null, 'B'], 'a vanished camera leaves its slot empty');
    assert.deepEqual(f.connections, []);
    for (const slots of [['B', 'B'], ['B'], ['B', null, null], [1, null], ['', null]])
      assert.equal((await f.call('panel/slots', { slots })).status, 400, JSON.stringify(slots));
  } finally { await f.close(); }
});

it('two visible slots open one upstream each and return per-camera frame envelopes', async () => {
  const f = await fixture();
  try {
    await until(async () => {
      const { body } = await f.frames('v1', Date.now(), ['A', 'B'], ['A', 'B']);
      return body.frames.A?.camera === 'A' && body.frames.B?.camera === 'B';
    });
    const { body } = await f.frames('v1', Date.now() + 1, ['A', 'B'], ['A', 'B']);
    assert.equal(typeof body.frames.A.jpeg, 'string');
    assert.equal(body.frames.A.kind, 'raw');
    assert.deepEqual(f.connections.sort(), ['A', 'B']);
    assert.deepEqual(f.hub.upstreamCameras().sort(), ['A', 'B']);
  } finally { await f.close(); }
});

it('holders share one upstream per camera; each release or expiry is per holder', async () => {
  let now = 1000;
  const f = await fixture({ now: () => now });
  try {
    await f.frames('v1', 1, ['A', null], ['A']);
    await f.frames('v2', 1, ['A', 'B'], ['A', 'B']);
    await f.call('group/frame?camera=A');
    await until(() => f.connections.length === 2);
    assert.deepEqual(f.connections.sort(), ['A', 'B'], 'one socket per distinct camera');
    assert.deepEqual(f.hub.holders('A').sort(), ['legacy:group', 'panel:v1', 'panel:v2']);
    now += 10000;
    await f.frames('v1', 2, ['A', null], ['A']);
    now += 6000;
    f.hub.sweep();
    assert.deepEqual(f.hub.holders('A'), ['panel:v1'], 'stale holders expired, the renewing one survives');
    assert.deepEqual(f.hub.upstreamCameras(), ['A']);
    await until(() => f.closed.includes('B'));
    assert.equal((await f.call('panel/release', { viewer: 'v1', seq: 3 })).status, 200);
    assert.equal(f.hub.upstreamCount, 0);
    await until(() => f.closed.filter(c => c === 'A').length === 1);
    assert.equal(f.connections.length, 2, 'no reconnect after the final holder left');
  } finally { await f.close(); }
});

it('a hidden but retained slot is not renewed and expires; an unselected slot releases immediately', async () => {
  let now = 0;
  const f = await fixture({ now: () => now });
  try {
    await f.frames('v', 1, ['A', 'B'], ['A', 'B']);
    now += 5000;
    await f.frames('v', 2, ['A', 'B'], ['A']); // B hidden (focus mode): no renewal
    now += 10001;
    f.hub.sweep();
    assert.deepEqual(f.hub.upstreamCameras(), ['A'], 'hidden B expired within 15 s of its last demand');
    const before = f.connections.length;
    await f.frames('v', 3, ['A', 'B'], ['A', 'B']);
    assert.deepEqual(f.hub.upstreamCameras().sort(), ['A', 'B']);
    await f.frames('v', 4, [null, 'B'], ['B']);
    assert.deepEqual(f.hub.upstreamCameras(), ['B'], 'old slot released immediately');
    assert.equal(f.connections.length, before + 1);
  } finally { await f.close(); }
});

it('replacing a slot releases the outgoing camera before opening the incoming one', async () => {
  const f = await fixture();
  const order: string[] = [];
  const { acquire, release } = f.hub;
  f.hub.acquire = (holder, camera, ttl) => { order.push('+' + camera); acquire.call(f.hub, holder, camera, ttl); };
  f.hub.release = (holder, camera) => { order.push('-' + (camera ?? '*')); release.call(f.hub, holder, camera); };
  try {
    await f.frames('v', 1, ['A', 'B'], ['A', 'B']);
    order.length = 0;
    await f.frames('v', 2, ['C', 'B'], ['C', 'B']);
    assert.deepEqual(order, ['-A', '+C', '+B']);
    assert.deepEqual(f.hub.upstreamCameras().sort(), ['B', 'C']);
    assert.ok(f.hub.upstreamCount <= 2);
  } finally { await f.close(); }
});

it('stale, replayed and late overlapping requests take no holds; releases cannot be resurrected', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.frames('v', 5, ['A', null], ['A'])).body.stale, undefined);
    const replay = await f.frames('v', 5, ['A', 'B'], ['A', 'B']);
    assert.equal(replay.body.stale, true);
    assert.deepEqual(f.hub.upstreamCameras(), ['A']);
    assert.equal((await f.frames('v', 4, ['A', 'B'], ['B'])).body.stale, true);
    assert.deepEqual(f.hub.upstreamCameras(), ['A']);
    // A stale release cannot kill the live viewer.
    await f.call('panel/release', { viewer: 'v', seq: 3 });
    assert.deepEqual(f.hub.upstreamCameras(), ['A']);
    await f.call('panel/release', { viewer: 'v', seq: 6 });
    assert.equal(f.hub.upstreamCount, 0);
    for (const seq of [5, 6]) assert.equal((await f.frames('v', seq, ['A', null], ['A'])).body.stale, true);
    assert.equal(f.hub.upstreamCount, 0, 'late requests did not resurrect the viewer');
    // A release for a never-seen viewer also blocks its older in-flight frames.
    await f.call('panel/release', { viewer: 'ghost', seq: 9 });
    assert.equal((await f.frames('ghost', 8, ['A', null], ['A'])).body.stale, true);
    assert.equal(f.hub.upstreamCount, 0);
  } finally { await f.close(); }
});

it('a release that overtakes an in-flight frames request wins the race', async () => {
  const f = await fixture({ catalogMaxAgeMs: 1 });
  try {
    let open: () => void = () => {};
    const gate = new Promise<void>(done => { open = done; });
    const read = f.panel.control.device.cameras;
    f.panel.control.device.cameras = async () => { await gate; return read(); };
    const pending = f.frames('v', 1, ['A', null], ['A']);
    await delay(30);
    assert.equal((await f.call('panel/release', { viewer: 'v', seq: 2 })).status, 200);
    open();
    const late = await pending;
    assert.equal(late.body.stale, true);
    assert.equal(f.hub.upstreamCount, 0);
    assert.deepEqual(f.connections, []);
  } finally { await f.close(); }
});

it('frames requests are validated and unknown cameras are never opened', async () => {
  const f = await fixture();
  try {
    for (const body of [{ viewer: 'v', seq: 1, slots: ['A', 'B', 'C'], visible: [] },
      { viewer: 'v', seq: 1, slots: ['A'], visible: [] },
      { viewer: 'v', seq: 1, slots: ['A', 'A'], visible: ['A'] },
      { viewer: 'v', seq: 1, slots: ['A', null], visible: ['B'] },
      { viewer: 'v', seq: 1, slots: ['A', null], visible: ['A', 'A'] },
      { viewer: 'v', seq: 1.5, slots: ['A', null], visible: [] },
      { viewer: 'v', seq: -1, slots: ['A', null], visible: [] },
      { viewer: 'v', seq: 2 ** 60, slots: ['A', null], visible: [] },
      { viewer: '../x', seq: 1, slots: ['A', null], visible: [] },
      { viewer: 'x'.repeat(129), seq: 1, slots: ['A', null], visible: [] }])
      assert.equal((await f.call('panel/frames', body)).status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal((await f.frames('3f2504e0-4f89-11d3-9a0c-0305e82c3301', 1, ['A', null], [])).status, 200);
    assert.equal((await f.frames('tab:3f2504e0', 1, ['A', null], [])).status, 200);
    const unknown = await f.frames('v', 1, ['gone', 'A'], ['gone']);
    assert.deepEqual(unknown.body.frames, { gone: null, A: null });
    assert.equal(f.hub.upstreamCount, 0);
    assert.deepEqual(f.connections, []);
  } finally { await f.close(); }
});

it('frames do not fetch the camera catalog per request', async () => {
  const f = await fixture({ catalogMaxAgeMs: 60000 });
  try {
    for (let seq = 1; seq <= 10; seq++) await f.frames('v', seq, ['A', 'B'], ['A', 'B']);
    assert.equal(f.env.cameraReads, 1);
  } finally { await f.close(); }
});

it('a disconnected camera is released by stable identity and its slot frame is null', async () => {
  const f = await fixture({ catalogMaxAgeMs: 1 });
  try {
    await f.frames('v', 1, ['A', 'B'], ['A', 'B']);
    assert.deepEqual(f.hub.upstreamCameras().sort(), ['A', 'B']);
    f.rows.splice(0, 1);
    await delay(5);
    const { body } = await f.frames('v', 2, ['A', 'B'], ['A', 'B']);
    assert.equal(body.frames.A, null);
    assert.deepEqual(f.hub.upstreamCameras(), ['B']);
  } finally { await f.close(); }
});

it('release runs while editing or preparation is in progress, and close clears every resource', async () => {
  const f = await fixture();
  try {
    await f.frames('v', 1, ['A', 'B'], ['A', 'B']);
    await f.call('group/frame?camera=C');
    f.setPreparing(true);
    assert.equal((await f.call('panel/format', { camera: 'A', choice: choice(HD), previous: '0'.repeat(64) })).status, 409);
    assert.equal((await f.call('panel/release', { viewer: 'v', seq: 2 })).status, 200);
    assert.deepEqual(f.hub.upstreamCameras(), ['C']);
    await f.frames('w', 1, ['A', null], ['A']);
    await f.panel.close();
    assert.equal(f.hub.upstreamCount, 0);
    await until(() => f.closed.length === f.connections.length);
  } finally { await f.close(); }
});

it('explicit selection starts an idle AIO source with the saved, then fallback, then first format', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'tv-panel-'));
  const idle = (id: number, stable_id: string, caps: object[]): Row =>
    ({ id, stable_id, name: stable_id, caps, srt_port: null, active_profile: null, recording_enabled: false });
  const rows = [idle(0, 'A', [HD, VGA]), idle(1, 'B', [HD]), idle(2, 'C', [HD, VGA]), { ...idle(3, 'D', [VGA]), ...active(5003) }];
  const f = await fixture({ workspace, rows });
  try {
    await f.call('panel/status');
    assert.equal(f.posts.length, 0, 'status never starts capture');
    assert.equal((await f.call('panel/select', { camera: 'A' })).status, 200);
    assert.match(f.posts[0].body.capability, /width=640,height=480/, 'fallback 640x480 JPEG');
    assert.equal(f.posts[0].body.only_if_idle, true);
    assert.equal((await f.call('panel/select', { camera: 'B' })).status, 200);
    assert.match(f.posts[1].body.capability, /width=1280/, 'first profile when no fallback is offered');
    assert.equal((await f.call('panel/format', { camera: 'C', choice: choice(HD) })).status, 200);
    assert.equal(f.posts.length, 2, 'idle format choice is saved without starting');
    assert.equal((await f.call('panel/select', { camera: 'C' })).status, 200);
    assert.match(f.posts[2].body.capability, /width=1280/, 'saved choice wins over the fallback');
    assert.equal((await f.call('panel/select', { camera: 'D' })).status, 200);
    assert.equal((await f.call('panel/select', { camera: 'A' })).status, 200);
    assert.equal(f.posts.length, 3, 'active sources are attached, never restarted');
    assert.ok(!f.panel.control.camera, 'the agent camera selection is not retargeted');
    assert.equal(f.hub.upstreamCount, 0, 'selection does not open previews; frame requests do');
    const status = (await f.call('panel/status')).body;
    assert.deepEqual(status.cameras.map((c: any) => c.capture.state), ['active', 'active', 'active', 'active']);
  } finally { await f.close(); }
});

it('an explicit choice is honoured; idle unsupported devices explain; NVR/old active streams just attach', async () => {
  const rows: Row[] = [{ id: 0, stable_id: 'A', name: 'A', caps: [HD, VGA], srt_port: null, active_profile: null, recording_enabled: false },
    { id: 1, stable_id: 'N', name: 'N', caps: [], recording_enabled: true, ...active(5001) },
    { id: 2, stable_id: 'O', name: 'O', caps: [VGA], recording_enabled: false, ...active(5002) }];
  const f = await fixture({ rows });
  try {
    assert.equal((await f.call('panel/select', { camera: 'A', choice: 'f'.repeat(64) })).status, 409);
    assert.equal((await f.call('panel/select', { camera: 'A', choice: choice(HD) })).status, 200);
    assert.match(f.posts[0].body.capability, /width=1280/);
    f.rows[0] = { ...f.rows[0], srt_port: null, active_profile: null };
    for (const [product, features, pattern] of [['aio', [], /safe camera preview start/], ['nvr', [FEATURE], /device camera controls/]] as const) {
      f.env.product = product; f.env.features = [...features];
      const refused = await f.call('panel/select', { camera: 'A' });
      assert.equal(refused.status, 409);
      assert.match(refused.body.error, pattern);
      for (const camera of ['N', 'O']) assert.equal((await f.call('panel/select', { camera })).status, 200, product + camera);
      const status = (await f.call('panel/status')).body;
      assert.deepEqual(status.cameras.slice(1).map((c: any) => c.capture.state), ['active', 'active']);
    }
    assert.equal(f.posts.length, 1);
    assert.equal((await f.call('panel/select', { camera: 'missing' })).status, 409);
  } finally { await f.close(); }
});

it('format changes need a fresh revision and recording explicitly off; selections persist across restarts', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'tv-panel-'));
  const f = await fixture({ workspace });
  try {
    const before = (await f.call('panel/status')).body.cameras[0].capture;
    assert.equal(before.state, 'active');
    const hd = before.choices.find((c: any) => c.label.startsWith('1280')).id;
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd })).status, 409, 'previous is required');
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd, previous: '0'.repeat(64) })).status, 409);
    f.rows[0].recording_enabled = true;
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd, previous: before.current.revision })).status, 409);
    delete f.rows[0].recording_enabled;
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd, previous: before.current.revision })).status, 409,
      'recording must be explicitly false');
    f.rows[0].recording_enabled = false;
    assert.equal(f.posts.length, 0);
    await f.frames('v', 1, ['A', null], ['A']);
    await until(() => f.connections.length === 1);
    const connections = f.connections.length;
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd, previous: before.current.revision })).status, 200);
    assert.deepEqual(f.posts.map(p => [p.path, p.body.port, p.body.only_if_idle]), [['/jpeg', 5000, false]]);
    await until(() => f.connections.length === connections + 1);
    assert.equal((await f.call('panel/format', { camera: 'A', choice: hd, previous: before.current.revision })).status, 409,
      'the old revision is now stale');
    await f.call('panel/slots', { slots: [null, 'A'] });
    await f.panel.flushPanelState();
    const files = readdirSync(join(workspace, '.framelab-state')).filter(name => name.endsWith('.json') || name.endsWith('.tmp'));
    assert.equal(files.length, 1);
    assert.ok(!files[0].endsWith('.tmp'));
    assert.deepEqual(JSON.parse(readFileSync(join(workspace, '.framelab-state', files[0]), 'utf8')).slots, [null, 'A']);
  } finally { await f.close(); }
  // A new bridge (new loopback port) for the same device restores the selections.
  const again = await fixture({ workspace, port: f.port });
  try {
    const status = (await again.call('panel/status')).body;
    assert.deepEqual(status.slots, [null, 'A']);
    assert.equal(status.cameras[0].capture.savedChoice, choice(HD));
  } finally { await again.close(); }
});

it('serialized state writes keep only the final selection', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'tv-panel-'));
  const f = await fixture({ workspace });
  try {
    await Promise.all([['A', 'B'], ['B', 'C'], ['C', null], [null, 'A']].map(slots => f.call('panel/slots', { slots })));
    await f.panel.flushPanelState();
    const file = f.panel.panelStateFile!;
    const saved = JSON.parse(readFileSync(file, 'utf8')).slots;
    assert.deepEqual((await f.call('panel/status')).body.slots, saved);
    assert.deepEqual(readdirSync(join(workspace, '.framelab-state')).filter(name => name.endsWith('.tmp')), []);
  } finally { await f.close(); }
});

it('legacy frame endpoints acquire a time-limited interest and stop after their holder expires', async () => {
  let now = 0;
  const f = await fixture({ now: () => now });
  try {
    await f.call('status');
    assert.equal(f.hub.upstreamCount, 0);
    await f.call('camera', { camera: 'A' });
    assert.equal(f.hub.upstreamCount, 0, 'selecting a camera does not subscribe');
    await f.call('frame.json');
    assert.deepEqual(f.hub.upstreamCameras(), ['A']);
    await f.call('camera', { camera: 'B' });
    assert.equal(f.hub.upstreamCount, 0, 'outgoing legacy camera released on selection');
    await f.call('frame');
    await f.call('group/frame?camera=C');
    assert.deepEqual(f.hub.upstreamCameras().sort(), ['B', 'C']);
    now += 15001;
    f.hub.sweep();
    assert.equal(f.hub.upstreamCount, 0);
  } finally { await f.close(); }
});

it('confirms independent regions against current camera geometry and flags a changed aspect before reuse', async () => {
  const f = await fixture();
  const circle = { kind: 'circle', source: [1280, 960], center: [.5, .5], radiusX: .15, radiusY: .2 };
  const polygon = { kind: 'polygon', source: [640, 480], points: [[.1, .2], [.7, .9], [.6, .3]] };
  try {
    assert.equal((await f.call('panel/region', { camera: 'missing', region: circle })).status, 409);
    assert.equal((await f.call('panel/region', { camera: 'A', region: { ...circle, radiusX: 2 } })).status, 400);
    assert.equal((await f.call('panel/region', { camera: 'A', region: circle })).status, 200);
    assert.equal((await f.call('panel/region', { camera: 'B', region: polygon })).status, 200);
    const before = (await f.call('panel/status')).body.cameras;
    assert.deepEqual(before[0].region, circle);
    assert.equal(before[0].regionNeedsReview, false);
    assert.deepEqual(before[1].region, polygon);
    f.rows[0].active_profile = { ...f.rows[0].active_profile, width: 720, height: 1280 };
    assert.equal((await f.call('panel/region', { camera: 'A', region: circle })).status, 409);
    const changed = (await f.call('panel/status')).body.cameras;
    assert.deepEqual(changed[0].region, circle);
    assert.equal(changed[0].regionNeedsReview, true);
    const portrait = { ...polygon, source: [720, 1280] };
    assert.equal((await f.call('panel/region', { camera: 'A', region: portrait })).status, 200);
    assert.equal((await f.call('panel/status')).body.cameras[0].regionNeedsReview, false);
    assert.equal((await f.call('panel/region', { camera: 'A', region: null })).status, 200);
    const cleared = (await f.call('panel/status')).body.cameras;
    assert.equal(cleared[0].region, null);
    assert.deepEqual(cleared[1].region, polygon);
    assert.deepEqual(f.posts, []);
  } finally { await f.close(); }
});

it('refuses to change or clear an area while an analysis is assigned to that camera', async () => {
  const f = await fixture();
  const circle = { kind: 'circle', source: [1280, 960], center: [.5, .5], radiusX: .15, radiusY: .2 };
  try {
    f.device.state = async () => ({ cameras: { A: { revision: 3, active: { digest: 'a'.repeat(64) }, previous: null } } });
    const refused = await f.call('panel/region', { camera: 'A', region: circle });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /Stop the analysis on this camera before changing its area/);
    assert.equal((await f.call('panel/region', { camera: 'A', region: null })).status, 409);
    assert.equal((await f.call('panel/region', { camera: 'B', region: circle })).status, 200);
    const cameras = (await f.call('panel/status')).body.cameras;
    assert.equal(cameras[0].region, null);
    assert.deepEqual(cameras[1].region, circle);
  } finally { await f.close(); }
});
