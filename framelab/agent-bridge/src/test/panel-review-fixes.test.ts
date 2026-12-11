// Offline regressions for the candidate-3 review findings: attempt state, bounded legacy grid
// previews and read-only attach during busy work. A loopback fake device only; no real hardware.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlWorkbench } from '../control-server.js';
import { DeviceClient } from '../device.js';

const FEATURE = 'camera_source_start_if_idle_v1';
const CAP = { media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' };

function message(camera: string, sequence: number) {
  const header = Buffer.from(JSON.stringify({ camera, kind: 'raw', frame: { camera, epoch: 'e', sequence: String(sequence) }, width: 1, height: 1 }));
  const prefix = Buffer.alloc(8);
  prefix.write('TVP1'); prefix.writeUInt32LE(header.length, 4);
  return Buffer.concat([prefix, header, Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
}
function send(socket: Duplex, payload: Buffer) {
  if (socket.destroyed || socket.writableEnded) return;
  const prefix = Buffer.alloc(payload.length < 126 ? 2 : 4);
  prefix[0] = 0x82;
  prefix[1] = payload.length < 126 ? payload.length : 126;
  if (payload.length >= 126) prefix.writeUInt16BE(payload.length, 2);
  socket.write(Buffer.concat([prefix, payload]));
}
async function until(check: () => Promise<boolean>, timeout = 3000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) { if (await check()) return; await delay(15); }
  assert.fail('expected transition did not occur');
}

type Hardware = { active: boolean; port?: number; failStart?: boolean; ignoreStart?: boolean; activateOnNextRead?: boolean };

async function fixture(ids: string[], options: { preparing?: () => boolean; camera?: string } = {}) {
  const clock = { t: 1_000_000 };
  const hardware = new Map<string, Hardware>(ids.map(id => [id, { active: false }]));
  const posts: string[] = [];
  const connections: string[] = [];
  const sockets = new Set<Duplex>();
  const timers = new Set<ReturnType<typeof setInterval>>();
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string') { socket.destroy(); return; }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', data => { if ((data[0] & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
    const camera = decodeURIComponent(request.url?.split('/cameras/')[1]?.split('/preview')[0] ?? '');
    connections.push(camera);
    let sequence = 0;
    // Frames flow only while the physical source is running.
    const timer = setInterval(() => { if (hardware.get(camera)?.active) send(socket, message(camera, ++sequence)); }, 15);
    timers.add(timer);
    socket.on('close', () => { clearInterval(timer); timers.delete(timer); sockets.delete(socket); });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback listener');
  const device = new DeviceClient(`http://127.0.0.1:${address.port}/framelab`);
  device.cameras = async () => [...hardware].map(([id, hw], index) => {
    const row = { id: index, stable_id: id, name: 'Camera ' + id, caps: [CAP], srt_port: hw.active ? hw.port ?? 5000 + index : null,
      active_profile: hw.active ? { codec: 'jpeg', width: 640, height: 480, fps_n: 30, fps_d: 1 } : null, recording_enabled: false };
    if (hw.activateOnNextRead) { hw.activateOnNextRead = false; hw.active = true; }
    return row;
  });
  device.state = async () => ({ cameras: {} });
  device.packages = async () => ({ packages: [] });
  device.capabilities = async () => ({});
  const applies: string[] = [];
  device.apply = async camera => { applies.push(camera); return {}; };
  device.captureApi = async (method: string, _path: string, input?: unknown) => {
    if (method === 'GET') return { product_id: 'aio', features: [FEATURE] };
    const command = input as { stable_id: string; port: number };
    posts.push(command.stable_id);
    const hw = hardware.get(command.stable_id)!;
    if (hw.failStart) throw new Error('Capture pipeline failed to start.');
    if (!hw.ignoreStart) { hw.active = true; hw.port = command.port; }
    return {};
  };
  const panel = new ControlWorkbench({ device, baseUrl: device.url, workspace: '', camera: options.camera ?? '',
    selectCamera: () => {}, fingerprint: () => 'fingerprint', candidate: () => ({ dirty: false }),
    isPreparing: options.preparing, prepare: async () => ({ content: [] }), finalize: async () => {},
    previewTiming: { initialTimeoutMs: 1000, stallTimeoutMs: 1000, freshMs: 400, retryInitialMs: 50, retryMaxMs: 100 },
    panelTiming: { now: () => clock.t, catalogMaxAgeMs: 1 } });
  const connection = await panel.start();
  const request = (path: string, body?: unknown) => fetch(connection.api + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + connection.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async (path: string, body?: unknown) => (await request(path, body)).json();
  const status = async () => {
    const value = await json('panel/status');
    return { slots: value.slots as [string | null, string | null],
      state: (id: string) => value.cameras.find((c: { id: string }) => c.id === id)?.capture as { state: string; message: string } };
  };
  return { panel, clock, hardware, posts, applies, connections, request, json, status,
    async close() {
      await panel.close();
      for (const timer of timers) clearInterval(timer);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(done => server.close(() => done()));
    } };
}

it('a confirmed running source stays active after frames, viewer release and elapsed time, and a failed start recovers', async () => {
  const f = await fixture(['A', 'B']);
  f.hardware.get('B')!.failStart = true;
  try {
    assert.equal((await f.request('panel/select', { camera: 'A' })).status, 200);
    assert.equal((await f.request('panel/slots', { slots: ['A', 'B'] })).status, 200);
    let seq = 0;
    await until(async () => (await f.json('panel/frames', { viewer: 'v1', seq: ++seq, slots: ['A', 'B'], visible: ['A'] })).frames.A !== null);
    assert.equal((await f.status()).state('A').state, 'live');
    // Drop the viewer (focus lost), then let well over 15 s pass on the controlled clock.
    assert.equal((await f.request('panel/release', { viewer: 'v1', seq: ++seq })).status, 200);
    assert.equal(f.panel.previewResources.upstreamCount, 0);
    f.clock.t += 20_000;
    let view = await f.status();
    assert.equal(view.state('A').state, 'active', 'a running source must never become a fault from elapsed time');
    assert.equal(view.slots[0], 'A');

    // A start that genuinely failed is a fault with its reason...
    const failed = await f.request('panel/select', { camera: 'B' });
    assert.equal(failed.status, 409);
    view = await f.status();
    assert.equal(view.state('B').state, 'fault');
    assert.match(view.state('B').message, /failed to start/);
    assert.deepEqual(view.slots, ['A', null]);
    // ...until the hardware is later started by other means: the device is the authority.
    f.hardware.get('B')!.active = true;
    view = await f.status();
    assert.equal(view.state('B').state, 'active');
    assert.deepEqual(view.slots, ['A', 'B']);
    f.clock.t += 20_000;
    view = await f.status();
    assert.equal(view.state('A').state, 'active');
    assert.equal(view.state('B').state, 'active');

    // Reopening attaches to both running sources without any new start command.
    const before = f.posts.length;
    let frames: Record<string, unknown> = {};
    await until(async () => {
      frames = (await f.json('panel/frames', { viewer: 'v2', seq: ++seq, slots: ['A', 'B'], visible: ['A', 'B'] })).frames;
      return frames.A !== null && frames.B !== null;
    });
    assert.equal(f.posts.length, before);
    assert.deepEqual(f.posts, ['A', 'B']);
    assert.deepEqual(f.applies, []);
  } finally { await f.close(); }
});

it('an accepted start the device never confirms is a fault only after the wait; a confirmed one without demand is active', async () => {
  const f = await fixture(['A', 'B']);
  f.hardware.get('B')!.ignoreStart = true;
  try {
    assert.equal((await f.request('panel/select', { camera: 'A' })).status, 200);
    assert.equal((await f.request('panel/select', { camera: 'B' })).status, 200);
    let view = await f.status();
    assert.equal(view.state('A').state, 'active');
    assert.equal(view.state('B').state, 'waiting');
    f.clock.t += 16_000;
    view = await f.status();
    assert.equal(view.state('A').state, 'active');
    assert.equal(view.state('B').state, 'fault');
    // A later physical start clears the unmet attempt.
    f.hardware.get('B')!.active = true;
    assert.equal((await f.status()).state('B').state, 'active');
    assert.equal(f.panel.previewResources.upstreamCount, 0, 'status never opens previews');
  } finally { await f.close(); }
});

it('the legacy grid route keeps at most two previews under demand, never starts capture, and panel viewers stay independent', async () => {
  const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const f = await fixture(ids);
  for (const id of ids) f.hardware.get(id)!.active = true;
  try {
    const frame = async (id: string) => (await f.json('group/frame?camera=' + id)).frame;
    // An old client polls all eight in order; the first two are kept, the rest get no frame.
    await until(async () => {
      const frames = [];
      for (const id of ids) frames.push(await frame(id));
      for (const later of frames.slice(2)) assert.equal(later, null);
      return frames[0]?.camera === 'A' && frames[1]?.camera === 'B';
    });
    assert.deepEqual(f.panel.previewResources.upstreamCameras().sort(), ['A', 'B']);
    assert.deepEqual([...new Set(f.connections)].sort(), ['A', 'B'], 'no retire/reopen thrash on other cameras');
    assert.equal(f.connections.length, 2);

    // An explicit panel viewer is independent of the legacy bound.
    let seq = 0;
    await until(async () => (await f.json('panel/frames', { viewer: 'p', seq: ++seq, slots: ['C', 'D'], visible: ['C', 'D'] })).frames.D !== null);
    assert.deepEqual(f.panel.previewResources.upstreamCameras().sort(), ['A', 'B', 'C', 'D']);
    assert.equal(await frame('E'), null);
    assert.notEqual(await frame('A'), null);

    // Prototype-free frame map: any stable id is echoed as its own key.
    const odd = await f.json('panel/frames', { viewer: 'p', seq: ++seq, slots: ['__proto__', 'C'], visible: ['C'] });
    assert.ok(Object.hasOwn(odd.frames, '__proto__'));
    assert.equal(odd.frames.__proto__, null);

    // After the first two go idle for the hold, a different camera may take a slot.
    f.clock.t += 15_001;
    await until(async () => (await frame('E'))?.camera === 'E');
    assert.equal(f.panel.previewResources.holders('A').length, 0);
    assert.equal(f.panel.previewResources.peek('A'), undefined);
    await until(async () => (await frame('F'))?.camera === 'F'); // admitted as the second slot
    assert.equal(await frame('G'), null);
    assert.deepEqual(f.panel.previewResources.held('legacy:group').sort(), ['E', 'F']);
    assert.deepEqual(f.posts, [], 'the grid route never starts physical capture');
    assert.deepEqual(f.applies, []);
  } finally { await f.close(); }
});

it('attaching to a running source succeeds during preparation and editing; idle starts stay guarded and recheck the device', async () => {
  let preparing = true;
  const f = await fixture(['A', 'B', 'C'], { preparing: () => preparing, camera: 'A' });
  f.hardware.get('A')!.active = true;
  try {
    assert.equal((await f.request('panel/select', { camera: 'A' })).status, 200);
    assert.equal(f.panel.changingDevice, false);
    const idle = await f.request('panel/select', { camera: 'B' });
    assert.equal(idle.status, 409);
    assert.match((await idle.json()).error, /Wait for editing and device operations/);
    assert.equal((await f.request('panel/format', { camera: 'B', choice: 'a'.repeat(64) })).status, 409);
    assert.deepEqual(f.posts, []);

    preparing = false;
    assert.equal((await f.request('authoring/begin', {})).status, 200);
    assert.equal((await f.request('panel/select', { camera: 'A' })).status, 200);
    assert.equal((await f.request('panel/select', { camera: 'B' })).status, 409);
    assert.deepEqual(f.posts, []);
    assert.equal(f.hardware.get('B')!.active, false);
    assert.equal((await f.request('authoring/finish', { aborted: true })).status, 200);

    // Inside the guard the device is re-read: a source that started meanwhile is attached, not started.
    f.hardware.get('C')!.activateOnNextRead = true;
    assert.equal((await f.request('panel/select', { camera: 'C' })).status, 200);
    assert.deepEqual(f.posts, []);
    assert.equal(f.panel.changingDevice, false);

    // With no busy work an idle start proceeds exactly once.
    assert.equal((await f.request('panel/select', { camera: 'B' })).status, 200);
    assert.deepEqual(f.posts, ['B']);
    assert.deepEqual(f.applies, []);
  } finally { await f.close(); }
});
