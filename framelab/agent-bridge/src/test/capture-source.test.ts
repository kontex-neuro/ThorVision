import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CaptureSourceControl } from '../capture-source.js';
import { DeviceClient, DeviceError } from '../device.js';

function fixture() {
  const device = new DeviceClient('http://127.0.0.1:1/framelab');
  const cap = { media_type: 'image/jpeg', format: '', width: 640, height: 480, framerate: '30/1' };
  const rows = [{ id: 5, name: 'Camera', stable_id: '/dev/v4l/by-path/camera', caps: [cap], srt_port: null as number | null,
    active_profile: null as Record<string, unknown> | null, recording_enabled: false },
  { id: 6, name: 'Other', stable_id: 'other', caps: [cap], srt_port: 5000, active_profile: {} }];
  let product = 'aio', fail = false, safeStart = true;
  const calls: { path: string; body: unknown }[] = [];
  device.cameras = async () => structuredClone(rows);
  device.captureApi = async (method, path, body) => {
    if (method === 'GET') return { product_id: product, features: safeStart ? ['camera_source_start_if_idle_v1'] : [] };
    calls.push({ path, body });
    if (fail) throw new DeviceError(409, 'Camera source is owned by recording/config');
    return { message: 'started' };
  };
  const capture = new CaptureSourceControl(device), camera = rows[0].stable_id;
  return { capture, rows, camera, calls, product: (value: string) => { product = value; }, fail: () => { fail = true; }, oldBackend: () => { safeStart = false; } };
}

it('discovery is read-only; explicit AIO start uses exact cap, identity and an unused port', async () => {
  const f = fixture(), status = await f.capture.status(f.camera);
  assert.equal(status.state, 'available'); assert.equal(f.calls.length, 0);
  await f.capture.start({ camera: f.camera, choice: status.choices[0].id }, f.camera);
  assert.deepEqual(f.calls, [{ path: '/jpeg', body: { id: 5, name: 'Camera', stable_id: f.camera, only_if_idle: true,
    capability: 'image/jpeg,width=640,height=480,framerate=30/1', port: 5001 } }]);
  assert.notEqual((await f.capture.status(f.camera)).state, 'live');
});

it('old AIO backends cannot receive a racy capture replacement request', async () => {
  const f = fixture(), available = await f.capture.status(f.camera); f.oldBackend();
  assert.equal((await f.capture.status(f.camera)).state, 'unavailable');
  await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, f.camera), /idle-only/);
  assert.deepEqual(f.calls, []);
});

it('active sources are retained without reconfiguration for both products', async () => {
  for (const product of ['aio', 'nvr']) {
    const f = fixture(); f.product(product); f.rows[0].srt_port = 9010;
    f.rows[0].active_profile = { codec: 'jpeg', width: 640 };
    assert.equal((await f.capture.status(f.camera)).state, 'active');
    await f.capture.start({ camera: f.camera, choice: '0'.repeat(64) }, f.camera);
    assert.equal(f.calls.length, 0);
  }
});

it('NVR, unknown devices, stale identity and changed capability cannot start capture', async () => {
  for (const product of ['nvr', 'unknown']) {
    const f = fixture(), available = await f.capture.status(f.camera); f.product(product);
    await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, f.camera), /only.*AIO/);
    assert.equal((await f.capture.status(f.camera)).state, 'unavailable'); assert.equal(f.calls.length, 0);
  }
  const f = fixture(), available = await f.capture.status(f.camera);
  await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, 'different'), /selection changed/);
  f.rows[0].caps = [];
  await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, f.camera), /format changed/);
  f.rows[0].stable_id = 'different';
  await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, f.camera), /stable identity/);
  assert.equal(f.calls.length, 0);
});

it('only a reviewed, current AIO format restarts the selected source on its existing port', async () => {
  const f = fixture(), row = f.rows[0];
  row.srt_port = 7901;
  row.active_profile = { codec: 'jpeg', width: 1280, height: 960, fps_n: 30, fps_d: 1 };
  const status = await f.capture.status(f.camera);
  assert.equal(status.current?.label, '1280 × 960 · 30 FPS · JPEG');
  assert.deepEqual(f.calls, []);
  const body = { camera: f.camera, choice: status.choices[0].id, previous: status.current?.revision };
  await f.capture.start(body, f.camera, 'restart');
  assert.deepEqual(f.calls, [{ path: '/jpeg', body: { id: 5, name: 'Camera', stable_id: f.camera,
    port: 7901, only_if_idle: false, capability: 'image/jpeg,width=640,height=480,framerate=30/1' } }]);
  row.recording_enabled = true;
  assert.deepEqual((await f.capture.status(f.camera)).choices, []);
  await assert.rejects(f.capture.start(body, f.camera, 'restart'), /recorder/);
  row.recording_enabled = false; f.product('nvr');
  await assert.rejects(f.capture.start(body, f.camera, 'restart'), /only.*AIO/);
  f.product('aio'); row.srt_port = 9000;
  await assert.rejects(f.capture.start(body, f.camera, 'restart'), /format changed/);
  assert.equal(f.calls.length, 1);
});

it('unsupported formats are not offered and source refusal is surfaced without fallback', async () => {
  const f = fixture(); f.rows[0].caps[0].media_type = 'video/x-h264';
  assert.equal((await f.capture.status(f.camera)).choices.length, 0);
  f.rows[0].caps[0].media_type = 'video/x-h265';
  const available = await f.capture.status(f.camera); f.fail();
  await assert.rejects(f.capture.start({ camera: f.camera, choice: available.choices[0].id }, f.camera), /recording\/config/);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/h265');
});
