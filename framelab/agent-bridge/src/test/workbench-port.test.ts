import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Server } from 'node:net';
import { ControlWorkbench } from '../control-server.js';
import { DeviceClient } from '../device.js';

function workbench() {
  const device = new DeviceClient('http://127.0.0.1:1/analytics');
  const digest = 'a'.repeat(64);
  device.state = async () => ({ cameras: { cam: { revision: 1, active: { digest }, previous: null } } }) as any;
  device.packages = async () => ({ packages: [{ digest, ready: true }] }) as any;
  device.cameras = async () => [{ stable_id: 'cam', name: 'Test camera' }] as any;
  device.capabilities = async () => ({}) as any;
  return new ControlWorkbench({ device, baseUrl: device.url, workspace: 'test', camera: '',
    selectCamera: () => {}, fingerprint: () => 'f', candidate: () => ({ digest, dirty: false }),
    isPreparing: () => false, prepare: async () => ({ content: [] }), finalize: async () => {},
  } as any);
}

/** Make the next `failures` listen() calls fail with `code`, recording every requested port. */
function failListen(failures: number, code: string) {
  const original = Server.prototype.listen;
  const ports: unknown[] = [];
  Server.prototype.listen = function (this: Server, ...args: any[]) {
    ports.push(args[0]);
    if (ports.length <= failures) {
      const error = Object.assign(new Error(`simulated ${code}`), { code });
      process.nextTick(() => this.emit('error', error));
      return this;
    }
    return (original as any).apply(this, args);
  } as any;
  return { ports, restore: () => { Server.prototype.listen = original; } };
}

it('workbench listens on a loopback IANA private port and serves authenticated routes', async () => {
  const panel = workbench();
  try {
    const connection = await panel.start();
    const api = new URL(connection.api);
    assert.equal(api.hostname, '127.0.0.1');
    const port = Number(api.port);
    assert.ok(port >= 49152 && port <= 65535, `port ${port}`);
    assert.equal(new URL(connection.url).port, api.port);
    const denied = await fetch(connection.api + '/api/status');
    assert.equal(denied.status, 401);
    const status = await fetch(connection.api + '/api/status', { headers: { Authorization: 'Bearer ' + connection.token } });
    assert.equal(status.status, 200);
    await status.json();
  } finally { await panel.close(); }
});

it('workbench retries bind collisions and excluded ranges on fresh random private ports', async () => {
  const panel = workbench();
  const listen = failListen(2, 'EADDRINUSE');
  let connection;
  try { connection = await panel.start(); } finally { listen.restore(); }
  try {
    assert.equal(listen.ports.length, 3);
    for (const port of listen.ports) assert.ok(typeof port === 'number' && port >= 49152 && port <= 65535);
    const status = await fetch(connection.api + '/api/status', { headers: { Authorization: 'Bearer ' + connection.token } });
    assert.equal(status.status, 200);
    await status.body?.cancel();
  } finally { await panel.close(); }

  const excluded = workbench();
  const access = failListen(1, 'EACCES');
  try { await excluded.start(); } finally { access.restore(); }
  assert.equal(access.ports.length, 2);
  await excluded.close();
});

it('workbench reports non-retryable listen errors with cause and removes its listeners', async () => {
  const panel = workbench();
  const server = (panel as any).server as Server;
  const baseline = { error: server.listenerCount('error'), listening: server.listenerCount('listening') };
  const listen = failListen(1, 'EINVAL');
  try {
    await assert.rejects(panel.start(), (error: any) => {
      assert.match(error.message, /could not listen on 127\.0\.0\.1.*simulated EINVAL/);
      assert.equal(error.cause.code, 'EINVAL');
      return true;
    });
  } finally { listen.restore(); }
  assert.equal(listen.ports.length, 1);
  assert.equal(server.listenerCount('error'), baseline.error);
  assert.equal(server.listenerCount('listening'), baseline.listening);
  await panel.close();
});
