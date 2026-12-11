import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ControlWorkbench } from '../control-server.js';
import { DeviceClient } from '../device.js';

function message(camera: string, sequence = 1, kind = 'raw', epoch = 'epoch', extra: object = {}) {
  const header = Buffer.from(JSON.stringify({ camera, kind, frame: { camera, epoch, sequence: String(sequence) }, width: 1, height: 1, ...extra }));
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
async function until(check: () => Promise<boolean>, timeout = 1800) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) { if (await check()) return; await delay(10); }
  assert.fail('expected preview transition did not occur');
}
async function fixture(onConnect: (socket: Duplex, camera: string, count: number) => void,
  timing: { initialTimeoutMs?: number; stallTimeoutMs?: number; freshMs?: number; retryInitialMs?: number; retryMaxMs?: number } = {}) {
  const sockets = new Set<Duplex>();
  const connections: string[] = [];
  const server = createServer((_request, response) => response.writeHead(404).end());
  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string') { socket.destroy(); return; }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', data => { if ((data[0] & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
    const camera = decodeURIComponent(request.url?.split('/cameras/')[1]?.split('/preview')[0] ?? '');
    connections.push(camera);
    onConnect(socket, camera, connections.length);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback listener');
  const device = new DeviceClient(`http://127.0.0.1:${address.port}/framelab`);
  const cameras = [{ stable_id: 'A', name: 'A' }];
  device.cameras = async () => cameras;
  device.state = async () => ({ cameras: {} });
  device.packages = async () => ({ packages: [] });
  device.capabilities = async () => ({});
  const calls: string[] = [];
  device.apply = async () => { calls.push('apply'); return {}; };
  const panel = new ControlWorkbench({ device, baseUrl: device.url, workspace: '', camera: '',
    selectCamera: () => {}, fingerprint: () => '', candidate: () => ({ dirty: false }),
    prepare: async () => ({ content: [] }), finalize: async () => {},
    previewTiming: { initialTimeoutMs: 80, stallTimeoutMs: 100, freshMs: 50,
      retryInitialMs: 30, retryMaxMs: 120, ...timing } });
  const connection = await panel.start();
  const request = (path: string, body?: unknown) => fetch(connection.api + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + connection.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Status is read-only; a viewer explicitly requests a frame to keep its preview open.
  const poll = async () => { await panel.status(); await request('frame.json'); return panel.status(); };
  return { panel, cameras, connections, calls, request, device, poll,
    async close() { await panel.close(); for (const socket of sockets) socket.destroy();
      await new Promise<void>(done => server.close(() => done())); } };
}

it('the experimental grid reviews one digest, runs both cameras, keeps their processed frames separate, and handles unplugging', async () => {
  const digest = 'd'.repeat(64), applied = new Map<string, string>();
  const repeaters: ReturnType<typeof setInterval>[] = [];
  const f = await fixture((socket, camera) => {
    let sequence = camera === 'A' ? 100 : 200;
    repeaters.push(setInterval(() => send(socket, message(camera, ++sequence, applied.has(camera) ? 'processed' : 'raw')), 15));
  }, { freshMs: 250, initialTimeoutMs: 800, stallTimeoutMs: 600 });
  const ids = ['A','B'];
  const rows = () => ids.map((id, index) => ({ stable_id: id, name: 'Same model', id: index, srt_port: 5000 + index,
    active_profile: { codec:'jpeg', width:640, height:480, fps_n:30, fps_d:1 }, caps: [], recording_enabled:false }));
  f.device.cameras = async () => rows();
  f.device.packages = async () => ({ packages: [{ digest, ready:true, manifest:{name:'Test tracker'} }] });
  let limit = 1;
  f.device.capabilities = async () => ({limits:{max_active_cameras:limit}});
  f.device.captureApi = async () => ({product_id:'aio',features:['camera_source_start_if_idle_v1']});
  f.device.apply = async (camera, chosen) => { applied.set(camera, chosen); return {}; };
  f.device.state = async () => ({cameras:Object.fromEntries([...applied].map(([id, value]) => [id, {
    revision:1, active:{digest:value, config:{}},run:{state:'running'}
  }]))});
  try {
    const status = await (await f.request('group/status')).json();
    assert.equal(status.cameras.length,2);
    assert.equal((await f.request('group/review',{action:'apply',digest})).status,409);
    limit = 2;
    const reviewed = await (await f.request('group/review',{action:'apply',digest})).json();
    assert.deepEqual(reviewed.targets.map((t: {camera:string}) => t.camera),ids);
    assert.equal(applied.size,0);
    assert.equal((await f.request('group/execute',{id:reviewed.id})).status,202);
    await until(async () => (await (await f.request('group/status')).json()).results.length === 2);
    assert.deepEqual([...applied.entries()],[['A',digest],['B',digest]]);
    await until(async () => {
      const frames = await Promise.all(ids.map(async id => (await (await f.request('group/frame?camera='+id)).json()).frame));
      return frames.every((frame,i) => frame?.camera === ids[i] && frame.kind === 'processed');
    });
    ids.pop(); await f.request('group/status');
    assert.equal((await (await f.request('group/frame?camera=B')).json()).frame,null);
  } finally { for (const timer of repeaters) clearInterval(timer); await f.close(); }
});

it('starts reviewed idle captures on separate ports and reports a per-camera analysis failure', async () => {
  const f = await fixture(() => {});
  const digest = 'a'.repeat(64);
  const ports = new Map<string, number>();
  const attempts: string[] = [];
  const cap = { media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' };
  f.device.cameras = async () => ['A', 'B'].map((camera, id) => ({
    id, stable_id: camera, name: 'Lab camera', caps: [cap], srt_port: ports.get(camera) ?? null,
    active_profile: ports.has(camera) ? { codec: 'jpeg', width: 640, height: 480, fps_n: 30, fps_d: 1 } : null,
    recording_enabled: false,
  }));
  f.device.capabilities = async () => ({ limits: { max_active_cameras: 2 } });
  f.device.packages = async () => ({ packages: [{ digest, ready: true, manifest: { name: 'Tracker' } }] });
  f.device.captureApi = async (method, path, input) => {
    if (method === 'GET') return { product_id: 'aio', features: ['camera_source_start_if_idle_v1'] };
    const command = input as { stable_id: string; only_if_idle: boolean; port: number };
    assert.equal(path, '/jpeg');
    assert.equal(command.only_if_idle, true);
    ports.set(command.stable_id, command.port);
    return {};
  };
  f.device.apply = async (camera, selected) => {
    attempts.push(camera);
    assert.equal(selected, digest);
    if (camera === 'B') throw new Error('Camera B unavailable');
    return {};
  };
  try {
    const review = await (await f.request('group/review', { action: 'apply', digest })).json();
    assert.deepEqual(review.targets.map((t: { start?: {label: string} }) => t.start?.label),
      ['640 × 480 · 30 FPS · JPEG', '640 × 480 · 30 FPS · JPEG']);
    assert.equal(ports.size, 0);
    assert.deepEqual(attempts, []);
    assert.equal((await f.request('group/execute', { id: review.id })).status, 202);
    await until(async () => (await (await f.request('group/status')).json()).results.length === 2);
    assert.deepEqual([...ports], [['A', 5000], ['B', 5001]]);
    assert.deepEqual(attempts, ['A', 'B']);
    const { results } = await (await f.request('group/status')).json();
    assert.deepEqual(results, [{ camera: 'A', message: 'Analysis active' }, { camera: 'B', message: 'Camera B unavailable' }]);
  } finally { await f.close(); }
});

it('normalizes the original processed TVP1 header without relaxing preview identity or JPEG validation', async () => {
  const legacy = { kind: undefined, run_id: 'd5b72497-4c16-4a60-a1c0-3f6845cb2dff', result_seq: '264' };
  const f = await fixture((socket, camera) => {
    send(socket, message(camera, 1, 'raw', 'epoch', legacy));
    for (const extra of [{ ...legacy, run_id: undefined }, { ...legacy, run_id: '' }, { ...legacy, run_id: 12 },
      { ...legacy, result_seq: undefined }, { ...legacy, result_seq: '1.2' }, { ...legacy, kind: 'unknown' },
      { ...legacy, frame: { camera: 'wrong-camera', epoch: 'epoch', sequence: '2' } },
      { ...legacy, frame: { camera, epoch: 'epoch', sequence: 'not-decimal' } }])
      send(socket, message(camera, 2, 'raw', 'epoch', extra));
    send(socket, message('wrong-camera', 2, 'raw', 'epoch', legacy));
    send(socket, message(camera, 2, 'raw', 'epoch', legacy).subarray(0, -1));
  }, { initialTimeoutMs: 500, stallTimeoutMs: 500, freshMs: 400 });
  try {
    await until(async () => (await f.poll()).recovery.preview.state === 'live');
    await delay(30);
    const status = await f.panel.status();
    assert.equal(status.preview?.frame.sequence, '1');
    assert.equal(status.preview?.kind, 'processed');
    assert.equal(status.capture.state, 'live');
    const image = await f.request('frame');
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('X-Frame-Kind'), 'processed');
    const native = await f.request('frame.json').then(response => response.json());
    assert.equal(native.frame.sequence, '1');
    assert.equal(native.frame.kind, 'processed');
    assert.deepEqual(f.calls, []);
    assert.equal(f.connections.length, 1);
  } finally { await f.close(); }
});

it('recovers an open but silent preview socket without activating an analysis', async () => {
  const f = await fixture((socket, camera, count) => { if (count > 1) send(socket, message(camera)); });
  try {
    const first = await f.poll();
    assert.equal(first.recovery.preview.state, 'connecting');
    await until(async () => (await f.poll()).recovery.preview.state === 'live');
    assert.equal(f.connections.length, 2);
    assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});

it('replayed frames cannot renew the preview lease, and stale HTTP frames are never served', async () => {
  const repeaters = new Set<ReturnType<typeof setInterval>>();
  const f = await fixture((socket, camera, count) => {
    send(socket, message(camera, count));
    if (count === 1) {
      const timer = setInterval(() => send(socket, message(camera, 1)), 10);
      repeaters.add(timer); socket.on('close', () => { clearInterval(timer); repeaters.delete(timer); });
    }
  }, { stallTimeoutMs: 150, freshMs: 50 });
  try {
    await until(async () => (await f.poll()).recovery.preview.state === 'live');
    await delay(70);
    const stale = await f.panel.status();
    assert.equal(stale.preview, null);
    assert.deepEqual(await f.request('frame.json').then(response => response.json()), { frame: null });
    await until(async () => { const status = await f.poll(); return status.preview?.frame.sequence === '2'; });
    assert.equal(f.connections.length, 2);
  } finally { for (const timer of repeaters) clearInterval(timer); await f.close(); }
});

it('HTTP and native frame envelopes carry their exact camera identity and omit stale images', async () => {
  const camera = '/dev/v4l/by-path/USB camera:1';
  // Freshness is measured with performance.now() inside the preview, so the window must comfortably
  // outlast the identity readback below even under a loaded concurrent `npm test`. The stall watchdog
  // must outlast the explicit expiration wait: a stall-triggered reconnect would clear (and the fixture
  // would resend) the frame, so expiry would no longer be attributable to the freshness window.
  const freshMs = 1500;
  const f = await fixture((socket, selected) => send(socket, message(selected)),
    { initialTimeoutMs: 10000, stallTimeoutMs: 20000, freshMs });
  f.cameras[0] = { stable_id: camera, name: 'Camera with an encoded path' };
  try {
    await until(async () => (await f.poll()).preview?.camera === camera, 5000);
    // The single frame was observed no later than this instant, so it is certainly stale after freshMs.
    const observedBy = performance.now();
    const image = await f.request('frame');
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('X-Frame-Camera'), encodeURIComponent(camera));
    assert.equal(image.headers.get('X-Frame-Sequence'), '1');
    assert.ok((await image.arrayBuffer()).byteLength > 0);
    const native = await f.request('frame.json').then(response => response.json());
    assert.equal(native.frame.camera, camera);
    assert.equal(native.frame.sequence, '1');
    await delay(Math.max(0, observedBy + freshMs + 50 - performance.now()));
    assert.equal(f.connections.length, 1, 'the stale frame must expire by freshness, not via a reconnect');
    const stale = await f.request('frame');
    assert.equal(stale.status, 204);
    assert.equal(stale.headers.get('X-Frame-Camera'), null);
    assert.equal((await stale.arrayBuffer()).byteLength, 0);
    assert.deepEqual(await f.request('frame.json').then(response => response.json()), { frame: null });
  } finally { await f.close(); }
});

it('frequent status/frame polls respect retry backoff after an immediate disconnect', async () => {
  const starts: number[] = [];
  const f = await fixture(socket => { starts.push(performance.now()); socket.end(); },
    { retryInitialMs: 60, retryMaxMs: 120 });
  try {
    await until(async () => { await f.panel.status(); await f.request('frame.json'); return starts.length >= 3; });
    assert.ok(starts[1] - starts[0] >= 50, String(starts));
    assert.ok(starts[2] - starts[1] >= 105, String(starts));
  } finally { await f.close(); }
});

it('changing cameras cancels a queued old-camera reconnect and never serves its cached frame', async () => {
  let firstSocket: Duplex | undefined;
  const f = await fixture((socket, camera) => {
    if (camera === 'A') firstSocket = socket;
    send(socket, message(camera));
  }, { retryInitialMs: 200, retryMaxMs: 200, stallTimeoutMs: 1000, freshMs: 800 });
  f.cameras.push({ stable_id: 'B', name: 'B' });
  try {
    await f.request('camera', { camera: 'A' });
    await until(async () => (await f.poll()).preview?.camera === 'A');
    firstSocket?.end();
    await until(async () => (await f.poll()).recovery.preview.retry_at !== null);
    await f.request('camera', { camera: 'B' });
    await until(async () => (await f.poll()).preview?.camera === 'B');
    await delay(260);
    assert.deepEqual(f.connections, ['A', 'B']);
    assert.equal((await f.panel.status()).preview?.camera, 'B');
    assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});

it('no-camera and same-camera reconnect transitions clear old video without restarting analysis', async () => {
  const f = await fixture((socket, camera, count) => send(socket, message(camera, count)),
    { stallTimeoutMs: 1000, freshMs: 800 });
  try {
    await until(async () => (await f.poll()).preview?.camera === 'A');
    f.cameras.length = 0;
    const absent = await f.panel.status();
    assert.equal(absent.recovery.camera, 'none');
    assert.equal(absent.recovery.preview.state, 'idle');
    assert.equal(absent.preview, null);
    assert.deepEqual(await f.request('frame.json').then(response => response.json()), { frame: null });
    f.cameras.push({ stable_id: 'A', name: 'A' });
    await until(async () => (await f.poll()).preview?.frame.sequence === '2');
    assert.equal((await f.panel.status()).recovery.camera, 'detected');
    assert.deepEqual(f.calls, []);
  } finally { await f.close(); }
});

it('wrong-camera and malformed data do not prevent silent-stream recovery', async () => {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const f = await fixture((socket, camera, count) => {
    if (count > 1) { send(socket, message(camera)); return; }
    const timer = setInterval(() => { send(socket, message('wrong-camera')); send(socket, Buffer.from('not TVP1')); }, 10);
    timers.add(timer); socket.on('close', () => { clearInterval(timer); timers.delete(timer); });
  });
  try {
    await until(async () => (await f.poll()).preview?.camera === 'A');
    assert.equal(f.connections.length, 2);
  } finally { for (const timer of timers) clearInterval(timer); await f.close(); }
});
