import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ControlSession, type ControlSnapshot } from '../control.js';
import { DeviceClient } from '../device.js';
import { recoverySnapshot, type PreviewRecovery } from '../recovery.js';

const digest = 'a'.repeat(64);
const idle: PreviewRecovery = { state: 'idle', kind: null, last_frame_at: null, retry_at: null };
function snapshot(state: unknown = {}): ControlSnapshot {
  return { camera: 'camera', cameras: [{ id: 'camera', name: 'Camera', discovered: true, state }],
    packages: [{ digest, ready: true }], state: {}, capabilities: {} };
}

it('distinguishes absent cameras, unavailable discovery and multiple unselected cameras', () => {
  const empty = snapshot();
  empty.cameras = [];
  assert.equal(recoverySnapshot(empty, idle).camera, 'none');
  empty.cameraDiscoveryError = 'device camera catalog unavailable';
  assert.equal(recoverySnapshot(empty, idle).camera, 'discovery-unavailable');
  const multiple = snapshot();
  multiple.camera = undefined;
  multiple.cameras.push({ id: 'other', name: 'Other', discovered: true, state: {} });
  assert.equal(recoverySnapshot(multiple, idle).camera, 'selection-required');
});

it('reports a live camera separately from its saved faulted analysis and exact restart digest', () => {
  const fault = { message: 'no video for 60 s', time: 1000, run_id: 'old' };
  const current = snapshot({ active: { digest, config: {} }, fault, run: null });
  current.packages.push({ digest: 'b'.repeat(64), ready: true });
  const status = recoverySnapshot(current, { state: 'live', kind: 'raw', last_frame_at: 2000, retry_at: null });
  assert.equal(status.camera, 'detected');
  assert.equal(status.preview.state, 'live');
  assert.equal(status.analysis.state, 'faulted');
  assert.deepEqual(status.analysis.fault, fault);
  assert.deepEqual(status.analysis.restart, { digest, ready: true });
});

it('does not let a saved historical fault override a healthy current run', () => {
  const fault = { message: 'historical source timeout', run_id: 'old' };
  for (const state of ['starting', 'running']) {
    const status = recoverySnapshot(snapshot({ active: { digest }, fault, run: { state } }), idle);
    assert.equal(status.analysis.state, state);
    assert.deepEqual(status.analysis.fault, fault);
    assert.equal(status.analysis.restart, null);
  }
  const failed = recoverySnapshot(snapshot({ active: { digest }, run: { state: 'running', fault } }), idle);
  assert.equal(failed.analysis.state, 'faulted');
});

it('never offers a restart that silently resets custom config or uses an unprepared package', () => {
  const custom = recoverySnapshot(snapshot({ active: { digest, config: { threshold: 0.7 } }, run: null }), idle);
  assert.equal(custom.analysis.restart?.ready, false);
  assert.match(custom.analysis.restart?.reason ?? '', /custom settings/);
  const unprepared = snapshot({ active: { digest, config: {} } });
  unprepared.packages = [{ digest, ready: false }];
  const result = recoverySnapshot(unprepared, idle);
  assert.equal(result.analysis.restart?.ready, false);
  assert.match(result.analysis.restart?.reason ?? '', /Prepare this saved analysis/);
});

it('a disconnected camera retains no selectable or restartable analysis in current-camera health', () => {
  const disconnected = snapshot({ active: { digest }, fault: { message: 'old' } });
  disconnected.cameras[0].discovered = false;
  const status = recoverySnapshot(disconnected, idle);
  assert.equal(status.camera, 'none');
  assert.deepEqual(status.analysis, { state: 'none', history_scope: 'unknown', fault: null, restart: null });
});

it('identifies saved USB-route history without claiming the physical camera owns it', () => {
  const current = snapshot({ active: { digest }, fault: { message: 'saved source fault' }, run: null });
  current.camera = '/dev/v4l/by-path/platform-usb-1';
  current.cameras[0].id = current.camera;
  current.cameras[0].name = 'New replacement camera';
  const result = recoverySnapshot(current, { state: 'live', kind: 'raw', last_frame_at: 2000, retry_at: null });
  assert.equal(result.analysis.history_scope, 'usb-port');
  assert.equal(result.preview.state, 'live');
  assert.equal(result.analysis.restart?.digest, digest);
  assert.equal(recoverySnapshot(snapshot(), idle).analysis.history_scope, 'camera-id');
});

it('explains missing advertised raw-preview support without rejecting actual live preview', () => {
  const stopped = snapshot({ active: { digest }, fault: { message: 'old timeout' } });
  const pending = recoverySnapshot(stopped, { ...idle, state: 'connecting' });
  assert.match(pending.preview.reason ?? '', /does not advertise raw camera preview/);
  const live = recoverySnapshot(stopped, { state: 'live', kind: 'raw', last_frame_at: 2000, retry_at: null });
  assert.equal(live.preview.reason, undefined);
  stopped.capabilities = { preview: { raw: true } };
  assert.equal(recoverySnapshot(stopped, idle).preview.reason, undefined);
  stopped.capabilities = {};
  stopped.cameras[0].discovered = false;
  assert.equal(recoverySnapshot(stopped, idle).preview.reason, undefined);
});

function selectionFixture() {
  const device = new DeviceClient('http://127.0.0.1:1/analytics');
  device.state = async () => ({ cameras: {} });
  device.packages = async () => ({ packages: [] });
  device.capabilities = async () => ({});
  device.cameras = async () => [{ stable_id: 'A' }, { stable_id: 'B' }];
  return { device, control: new ControlSession(device, { camera: 'A' }) };
}

it('an old discovery reply cannot clear a newer user camera selection', async () => {
  const { device, control } = selectionFixture();
  let release: (cameras: { stable_id: string }[]) => void = () => {};
  let reads = 0;
  device.cameras = () => ++reads === 1 ? new Promise(done => { release = done; })
    : Promise.resolve([{ stable_id: 'A' }, { stable_id: 'B' }]);
  const old = control.snapshot();
  await control.selectCamera('B');
  release([{ stable_id: 'A' }]);
  await old;
  assert.equal(control.camera, 'B');
});

it('the newest explicit selection wins even when older discovery completes later', async () => {
  const { device, control } = selectionFixture();
  let release: (cameras: { stable_id: string }[]) => void = () => {};
  let reads = 0;
  device.cameras = () => ++reads === 1 ? new Promise(done => { release = done; })
    : Promise.resolve([{ stable_id: 'A' }, { stable_id: 'B' }]);
  const older = control.selectCamera('A');
  const rejected = assert.rejects(older, /selection changed/);
  await control.selectCamera('B');
  release([{ stable_id: 'A' }, { stable_id: 'B' }]);
  await rejected;
  assert.equal(control.camera, 'B');
});

it('automatic selection rejects a catalog captured before a user camera change', async () => {
  const { control } = selectionFixture();
  const revision = control.cameraRevision;
  const old = await control.snapshot();
  await control.selectCamera('B');
  assert.throws(() => control.selectDiscovered('A', old.cameras, revision), /selection changed/);
  assert.equal(control.camera, 'B');
});
