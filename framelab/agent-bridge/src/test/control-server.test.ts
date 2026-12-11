import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ControlWorkbench } from '../control-server.js';
import { DeviceClient } from '../device.js';
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

async function fixture() {
  const device = new DeviceClient('http://127.0.0.1:1/analytics');
  const digest = 'a'.repeat(64), calls: string[] = [];
  const state = { cameras: { cam: { revision: 1, active: { digest }, previous: null } } };
  device.state = async () => structuredClone(state);
  device.packages = async () => ({ packages: [{ digest, ready: true }] });
  device.cameras = async () => [{ stable_id: 'cam', name: 'Test camera' }];
  device.capabilities = async () => ({});
  device.apply = async () => { calls.push('apply'); return { revision: ++state.cameras.cam.revision }; };
  let fingerprint = 'original', externallyPreparing = false, release: () => void = () => {};
  const panel = new ControlWorkbench({ device, baseUrl: device.url, workspace: 'test', camera: '',
    selectCamera: () => {}, fingerprint: () => fingerprint, candidate: () => ({ digest, dirty: false }),
    isPreparing: () => externallyPreparing,
    prepare: async () => { calls.push('prepare'); await new Promise<void>((done) => { release = done; }); return { content: [] }; },
    finalize: async () => { calls.push('finalize'); },
  });
  const connection = await panel.start();
  const request = (path: string, body?: any, headers: Record<string, string> = {}) => fetch(connection.api + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST', headers: { Authorization: 'Bearer ' + connection.token,
      'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { panel, connection, request, calls, digest, state, device, edit: () => { fingerprint = 'edited'; }, release: () => release(),
    externalPrepare: () => { externallyPreparing = true; } };
}

it('human preview start remains pending until frames and never prepares or activates analysis', async () => {
  const f = await fixture();
  let fail = false;
  f.device.cameras = async () => [{ id: 5, stable_id: 'cam', name: 'Test camera', srt_port: null, active_profile: null,
    caps: [{ media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' }] }];
  f.device.captureApi = async (method) => {
    if (method === 'GET') return { product_id: 'aio', features: ['camera_source_start_if_idle_v1'] };
    f.calls.push('source');
    if (fail) throw new Error('Camera source refused the requested profile');
    return { message: 'started' };
  };
  try {
    const initial = await f.request('status').then(response => response.json());
    assert.equal(initial.capture.state, 'available'); assert.deepEqual(f.calls, []);
    const body = { camera: 'cam', choice: initial.capture.choices[0].id };
    assert.equal((await f.request('preview/start', body)).status, 202);
    const waiting = await f.request('status').then(response => response.json());
    assert.equal(waiting.capture.state, 'waiting'); assert.equal(waiting.preview, null);
    assert.match(waiting.capture.message, /waiting for camera capture/);
    assert.equal(waiting.candidate.digest, initial.candidate.digest);
    assert.deepEqual(f.calls, ['source']);
    fail = true;
    assert.equal((await f.request('preview/start', body)).status, 409);
    const failed = await f.request('status').then(response => response.json());
    assert.equal(failed.capture.state, 'fault'); assert.match(failed.capture.message, /source refused/);
    f.externalPrepare();
    assert.equal((await f.request('preview/start', body)).status, 409);
    assert.deepEqual(f.calls, ['source', 'source']);
  } finally { await f.panel.close(); }
});

it('the live panel restarts capture on its original port and leaves the active analysis selected', async () => {
  const f = await fixture();
  let width = 1280;
  f.device.cameras = async () => [{ id: 5, stable_id: 'cam', name: 'Test camera', srt_port: 7901,
    active_profile: { codec: 'jpeg', width, height: 480, fps_n: 30, fps_d: 1 }, recording_enabled: false,
    caps: [{ media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' }] }];
  f.device.captureApi = async (method, path, body) => {
    if (method === 'GET') return { product_id: 'aio', features: ['camera_source_start_if_idle_v1'] };
    assert.deepEqual(body, { id: 5, name: 'Test camera', stable_id: 'cam', port: 7901, only_if_idle: false,
      capability: 'image/jpeg,width=640,height=480,framerate=30/1' });
    f.calls.push(path); width = 640;
    return { message: 'JPEG Stream started successfully' };
  };
  try {
    const before = await f.request('status').then(r => r.json());
    const body = { camera: 'cam', choice: before.capture.choices[0].id, previous: before.capture.current.revision };
    assert.equal((await f.request('preview/restart', body)).status, 202);
    const after = await f.request('status').then(r => r.json());
    assert.match(after.capture.current.label, /640 × 480/);
    assert.deepEqual(after.state.cameras.cam, before.state.cameras.cam);
    assert.equal((await f.request('preview/restart', body)).status, 409);
    assert.deepEqual(f.calls, ['/jpeg']);
  } finally { await f.panel.close(); }
});

it('local controls require a bearer token and reject foreign origins and hosts', async () => {
  const f = await fixture();
  try {
    assert.equal((await fetch(f.connection.api + '/api/status')).status, 401);
    assert.equal((await f.request('status', undefined, { Origin: 'https://attacker.example' })).status, 403);
    const hostStatus = await new Promise((done) => {
      const request = httpRequest(f.connection.api + '/api/status', { headers: { Host: 'attacker.example' } }, (response) => {
        response.resume(); done(response.statusCode);
      }); request.end();
    });
    assert.equal(hostStatus, 403);
    const page = await fetch(f.connection.api);
    assert.equal(page.status, 200);
    // Local agent hosts may embed the panel; remote sites may not.
    const ancestors = /frame-ancestors ([^;]*)/.exec(page.headers.get('content-security-policy')!)![1]!.split(' ');
    assert.deepEqual(ancestors, ["'self'", 'http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*', 'vscode-webview:']);
    const landing = await page.text();
    assert.ok(!landing.includes(f.connection.token));
    // The landing page is the cameras view; the single-camera view moved to /single.
    assert.equal(landing, await (await fetch(f.connection.api + '/cameras')).text());
    const single = await fetch(f.connection.api + '/single');
    assert.equal(single.status, 200);
    assert.equal(single.headers.get('content-type'), 'text/html');
    assert.notEqual(await single.text(), landing);
    assert.equal((await f.request('status')).status, 200);
  } finally { await f.panel.close(); }
});

it('the page fonts are served from two fixed paths with font types, and no other path is passed through', async () => {
  const f = await fixture();
  try {
    for (const [path, type, magic] of [['/fonts/Inter.ttf', 'font/ttf', '00010000'], ['/fonts/DDIN-Bold.otf', 'font/otf', '4f54544f']] as const) {
      const response = await fetch(f.connection.api + path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), type);
      assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString('hex'), magic);
    }
    for (const path of ['/fonts/', '/fonts/Inter.woff2', '/fonts/Inter.ttf/', '/fonts/..%2Fapp.js', '/fonts/%2e%2e%2frelease.json', '/index.html', '/release.json'])
      assert.equal((await fetch(f.connection.api + path)).status, 401, path);
    const page = await fetch(f.connection.api + '/style.css');
    assert.equal(page.headers.get('content-type'), 'text/css');
    assert.match(await page.text(), /url\("\/fonts\/Inter\.ttf"\)/);
  } finally { await f.panel.close(); }
});

it('the panel frame endpoint requires the token and reports no frame instead of failing', async () => {
  const f = await fixture();
  try {
    assert.equal((await fetch(f.connection.api + '/api/frame.json')).status, 401);
    const response = await f.request('frame.json');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { frame: null });
  } finally { await f.panel.close(); }
});

it('selects detected cameras independently of saved disconnected activations and reviews stop for the exact old camera', async () => {
  const f = await fixture();
  const old = { revision: 3, active: { digest: f.digest }, previous: null };
  f.device.state = async () => ({ cameras: { ...f.state.cameras, disconnected: old } });
  try {
    const status = await f.request('status').then((response) => response.json());
    assert.equal(status.camera, 'cam');
    assert.equal((await f.request('camera', { camera: 'disconnected' })).status, 409);
    const response = await f.request('disconnected/review', { camera: 'disconnected' });
    assert.equal(response.status, 200);
    const review = await response.json();
    assert.equal(review.action, 'stop');
    assert.equal(review.camera, 'disconnected');
    assert.equal(review.revision, 3);
    assert.equal((await f.request('status').then((response) => response.json())).camera, 'cam');
    assert.deepEqual(f.calls, []);
    f.device.cameras = async () => [];
    const absent = await f.request('status').then((response) => response.json());
    assert.equal(absent.camera, undefined);
  } finally { await f.panel.close(); }
});

it('a turn edit automatically prepares; unchanged and interrupted turns never prepare or activate', async () => {
  const f = await fixture();
  try {
    await f.request('authoring/begin', {}); await f.request('authoring/finish', {});
    assert.deepEqual(f.calls, []);
    await f.request('authoring/begin', {}); f.edit(); await f.request('authoring/finish', {});
    assert.deepEqual(f.calls, ['finalize']);
    await f.request('authoring/begin', {}); await f.request('authoring/finish', { aborted: true });
    assert.deepEqual(f.calls, ['finalize']);
  } finally { await f.panel.close(); }
});

it('saved work stays historical until this session edits or explicitly prepares it', async () => {
  const f = await fixture();
  const current = async () => (await f.request('status').then((r) => r.json())).candidate.currentSession;
  try {
    assert.equal(await current(), false);
    await f.request('authoring/begin', {}); await f.request('authoring/finish', {});
    assert.equal(await current(), false, 'an unchanged conversational turn does not claim saved work');
    await f.request('prepare', {});
    assert.equal(await current(), true, 'explicit prepare claims even an unchanged revision');
    f.release();
    assert.equal(await current(), true, 'another status/open keeps the same session candidate');
  } finally { f.release(); await f.panel.close(); }
  const edited = await fixture();
  try {
    edited.edit();
    assert.equal((await edited.request('status').then((r) => r.json())).candidate.currentSession, true);
  } finally { await edited.panel.close(); }
});

it('a turn that never finished does not lock out the next turn, and its edits still prepare', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.request('authoring/begin', {})).status, 200);
    f.edit();
    const resumed = await f.request('authoring/begin', {});
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).resumed, true);
    await f.request('authoring/finish', {});
    assert.deepEqual(f.calls, ['finalize']);
  } finally { await f.panel.close(); }
});

it('preparation is single flight and prevents reviewed device mutations while in progress', async () => {
  const f = await fixture();
  try {
    await f.request('prepare', {}); await f.request('prepare', {});
    assert.deepEqual(f.calls, ['prepare']);
    assert.equal((await f.request('camera', { camera: 'cam' })).status, 409);
    assert.equal((await f.request('authoring/begin', {})).status, 409);
    f.release();
    assert.equal((await f.request('status').then((r) => r.json())).busy, false);
  } finally { f.release(); await f.panel.close(); }
});

it('human review never activates until executed, and stale reviews cannot activate', async () => {
  const f = await fixture();
  try {
    await f.request('camera', { camera: 'cam' });
    const review = await f.request('review', { action: 'apply', digest: f.digest }).then((r) => r.json());
    assert.deepEqual(f.calls, []);
    f.state.cameras.cam.revision++;
    assert.equal((await f.request('execute', { id: review.id })).status, 202);
    assert.match((await f.request('status').then((r) => r.json())).operation.message, /activation changed/);
    assert.deepEqual(f.calls, []);
    const current = await f.request('review', { action: 'apply', digest: f.digest }).then((r) => r.json());
    assert.equal((await f.request('execute', { id: current.id })).status, 202);
    assert.deepEqual(f.calls, ['apply']);
  } finally { await f.panel.close(); }
});

it('agent-owned preparation blocks editing without offering a false panel cancellation', async () => {
  const f = await fixture();
  try {
    f.externalPrepare();
    const status = await f.request('status').then((r) => r.json());
    assert.equal(status.busy, true);
    assert.equal(status.canCancel, false);
    assert.equal((await f.request('authoring/begin', {})).status, 409);
    assert.equal((await f.request('prepare', {})).status, 409);
    assert.equal((await f.request('cancel', {})).status, 409);
    assert.deepEqual(f.calls, []);
  } finally { await f.panel.close(); }
});

it('authoring reserves ownership before awaiting device discovery', async () => {
  const f = await fixture();
  let entered: () => void = () => {}, release: () => void = () => {};
  const observed = new Promise<void>((done) => { entered = done; });
  const delayed = new Promise<void>((done) => { release = done; });
  const readState = f.device.state.bind(f.device);
  f.device.state = async () => { entered(); await delayed; return readState(); };
  try {
    const begin = f.request('authoring/begin', {});
    await observed;
    assert.equal(f.panel.changingDevice, true);
    assert.equal((await f.request('execute', { id: 'anything' })).status, 409);
    assert.equal((await f.request('prepare', {})).status, 409);
    assert.equal((await f.request('camera', { camera: 'cam' })).status, 409);
    release();
    assert.equal((await begin).status, 200);
    assert.deepEqual(f.calls, []);
  } finally { release(); await f.panel.close(); }
});

it('the local live-view host exits when its native MCP owner closes stdin', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../tools/server.js', import.meta.url))], {
    env: { ...process.env, THORVISION_WORKSPACE: mkdtempSync(join(tmpdir(), 'tv-owner-')),
      THORVISION_EXTENSIONS_URL: 'http://127.0.0.1:1/analytics', THORVISION_CAMERA: '' }, stdio: 'pipe',
  });
  const lines = createInterface({ input: child.stdout });
  const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
  const replies = new Map<number, (message: any) => void>();
  lines.on('line', (line) => { const message = JSON.parse(line); replies.get(message.id)?.(message); });
  const rpc = (id: number, method: string, params: unknown) => new Promise<any>((done) => {
    replies.set(id, done); send({ jsonrpc: '2.0', id, method, params });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('MCP owner close timed out')), 5000); });
  try {
    await Promise.race([rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'lifecycle-test', version: '1' } }), deadline]);
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const reply = await Promise.race([rpc(2, 'tools/call', { name: 'open_control_panel', arguments: {} }), deadline]);
    const connection = JSON.parse(reply.result.content[0].text);
    assert.equal((await fetch(connection.api)).status, 200);
    const exit = new Promise((done) => child.once('exit', done));
    child.stdin.end();
    assert.equal(await Promise.race([exit, deadline]), 0);
    await assert.rejects(fetch(connection.api));
  } finally { clearTimeout(timer); lines.close(); child.kill(); }
});

it('serves the shared starters asset and a token-guarded catalog-only demo route that never touches the device', async () => {
  const f = await fixture();
  try {
    const asset = await fetch(f.connection.api + '/starters.js');
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.match(await asset.text(), /Track the animal/);
    assert.equal((await fetch(f.connection.api + '/api/demo')).status, 401);
    const calls = f.calls.length;
    const answer = await (await f.request('demo')).json() as { demo: unknown };
    // No catalog ships in a standard build: the answer is explicit, and carries no recipe identity.
    assert.ok(answer.demo === null || (answer.demo as { options: object[] }).options.every((item) => Object.keys(item).sort().join() === 'label,prompt'));
    assert.equal(f.calls.length, calls);
  } finally { await f.panel.close(); }
});
