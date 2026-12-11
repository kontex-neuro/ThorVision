import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DeviceClient, DeviceError } from '../device.js';
import { summarizeDevice } from '../device-summary.js';

const now = Date.parse('2026-12-09T10:00:00Z');
function device(parts: { capabilities?: unknown; state?: unknown; cameras?: unknown[] | Error; offline?: boolean; hang?: boolean } = {}) {
  const client = new DeviceClient('http://192.168.177.100:8000/framelab');
  const reply = <T>(value: T): Promise<T> => parts.offline ? Promise.reject(new DeviceError(0, 'connect ECONNREFUSED'))
    : parts.hang ? new Promise<T>(() => {}) : Promise.resolve(value);
  client.capabilities = () => reply(parts.capabilities ?? {});
  client.state = () => reply(parts.state ?? { cameras: {} });
  client.cameras = () => parts.cameras instanceof Error ? Promise.reject(parts.cameras) : reply((parts.cameras ?? []) as any[]);
  return client;
}
const synced = { time_sync: { utc: '2026-12-09T10:00:01Z', synchronized: true, source: '192.168.177.101', available: true } };
const cameras = (...ids: string[]) => ids.map(id => ({ stable_id: id, name: 'Camera ' + id }));

it('summarizes an online device in one short line', async () => {
  assert.deepEqual(await summarizeDevice(device({ capabilities: synced, cameras: cameras('a', 'b') }), { now }),
    { online: true, text: '192.168.177.100 · online · 2 cameras · no analysis running · clock synced' });
});

it('counts running analyses and faults separately', async () => {
  const state = { cameras: {
    a: { revision: 2, active: { digest: 'a'.repeat(64) }, run: { state: 'running' } },
    b: { revision: 1, active: { digest: 'b'.repeat(64) }, run: { state: 'faulted', fault: { message: 'worker exited' } } },
    c: { revision: 0, active: null, previous: null } } };
  assert.equal((await summarizeDevice(device({ capabilities: synced, state, cameras: cameras('a', 'b', 'c') }), { now })).text,
    '192.168.177.100 · online · 3 cameras · 1 analysis running · 1 analysis fault · clock synced');
  const two = { cameras: { a: state.cameras.a, c: { ...state.cameras.a, active: { digest: 'c'.repeat(64) } } } };
  assert.equal((await summarizeDevice(device({ state: two, cameras: cameras('a') }), { now })).text,
    '192.168.177.100 · online · 1 camera · 2 analyses running');
});

it('reports clock problems and leaves out an unknown clock', async () => {
  const off = { time_sync: { utc: '2026-12-09T10:05:00Z', synchronized: true, source: 'x', available: true } };
  assert.match((await summarizeDevice(device({ capabilities: off }), { now })).text, / · clock off by 5 min$/);
  const unsynced = { time_sync: { utc: '2026-12-09T10:00:00Z', synchronized: false, source: null, available: true } };
  assert.match((await summarizeDevice(device({ capabilities: unsynced }), { now })).text, / · clock not synced$/);
  assert.equal((await summarizeDevice(device(), { now })).text, '192.168.177.100 · online · no cameras · no analysis running');
});

it('says when the device or its camera list cannot be reached', async () => {
  assert.deepEqual(await summarizeDevice(device({ offline: true }), { now }),
    { online: false, text: 'Not reachable at 192.168.177.100. Check that the device is on and connected to this PC.' });
  assert.equal((await summarizeDevice(device({ hang: true }), { now, timeoutMs: 20 })).online, false);
  assert.equal((await summarizeDevice(device({ cameras: new DeviceError(500, 'camera service offline') }), { now })).text,
    '192.168.177.100 · online · cameras unavailable · no analysis running');
});
