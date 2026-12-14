// The bridge reaches the device only through the ThorVision Desktop gateway (gateway.ts).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SDK_SNAPSHOT } from '../adapters/common.js';
import { DeviceClient } from '../device.js';
import { DESKTOP_NOT_RUNNING, Gateway, GatewayError, loopbackOrigin, readDiscovery } from '../gateway.js';
import { createServer as createTools, sampleFrames, type ToolContext } from '../tools/server.js';
import { FakeGateway, JPEG, startGateway, tvp1, watchFetch } from './fake-gateway.js';

const EXAMPLE = join(SDK_SNAPSHOT, 'examples', 'moving_green_box');
const textOf = (result: any) => result.content.filter((item: any) => item.type === 'text').map((item: any) => item.text).join('');
const instance = '87654321-4321-4321-8321-cba987654321';
const dio = { schema_version: 1, state: 'ready', publisher_instance: instance, protocol_version: 4,
  valid_input_mask: 255, valid_output_mask: 255, input_bits: 0, output_bits: 0,
  output_revision: '7', fpga_timestamp_us: '8', spi_sequence: '9', sample_age_ms: 20, watchdog_timeout_ms: 2000 };

async function tools(device: DeviceClient, camera = 'cam', savedProject = true) {
  const workspace = mkdtempSync(join(tmpdir(), 'tv-gateway-tools-'));
  mkdirSync(join(workspace, 'package'));
  if (savedProject) cpSync(EXAMPLE, join(workspace, 'package'), { recursive: true });
  const context: ToolContext = { workspace, camera, device, snapshot: SDK_SNAPSHOT };
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createTools(context).connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  return { client, context };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

describe('gateway discovery and access', () => {
  let fetches: ReturnType<typeof watchFetch>;
  let directory = '';
  beforeEach(() => { fetches = watchFetch(); directory = mkdtempSync(join(tmpdir(), 'tv-discovery-')); });
  afterEach(() => fetches.restore());

  it('accepts only http://127.0.0.1:<port> and ws://127.0.0.1:<port>', () => {
    assert.equal(loopbackOrigin('http://127.0.0.1:4000', 'http'), 'http://127.0.0.1:4000');
    assert.equal(loopbackOrigin('ws://127.0.0.1:4001/', 'ws'), 'ws://127.0.0.1:4001');
    for (const value of ['http://localhost:4000', 'http://example.invalid:4000', 'http://0.0.0.0:4000', 'http://[::1]:4000',
      'https://127.0.0.1:4000', 'http://127.0.0.1', 'http://127.0.0.1:0', 'http://127.0.0.1:70000', 'http://127.0.0.1:4000/framelab',
      'http://u@127.0.0.1:4000', 'http://127.0.0.1:4000?x=1', 'http://127.0.0.2:4000', 'ws://127.0.0.1:4000', 42, null])
      assert.throws(() => loopbackOrigin(value, 'http'), String(value));
  });

  it('a discovery url that is not loopback is "not running" and nothing is sent', async () => {
    const file = join(directory, 'g.json');
    for (const url of ['http://example.invalid:8000', 'http://localhost:8000', 'http://127.0.0.1:8000/framelab']) {
      writeFileSync(file, JSON.stringify({ url, ws_url: 'ws://127.0.0.1:8001', token: 't', pid: process.pid }));
      const device = new DeviceClient(new Gateway({ discoveryFile: file }));
      await assert.rejects(device.capabilities(), (error: GatewayError) => error.code === 'desktop_not_running');
      assert.throws(() => readDiscovery(file), /not running/);
    }
    assert.deepEqual(fetches.urls, []);
  });

  it('a missing or unreadable discovery file is "not running" with no request', async () => {
    const missing = new DeviceClient(new Gateway({ discoveryFile: join(directory, 'absent.json') }));
    await assert.rejects(missing.state(), (error: GatewayError) => error.code === 'desktop_not_running'
      && error.message.startsWith(DESKTOP_NOT_RUNNING));
    const file = join(directory, 'broken.json');
    for (const content of ['{', '[]', JSON.stringify({ url: 'http://127.0.0.1:1', ws_url: 'ws://127.0.0.1:2', pid: process.pid }),
      JSON.stringify({ url: 'http://127.0.0.1:1', ws_url: 'ws://127.0.0.1:2', token: 't', pid: 'x' })]) {
      writeFileSync(file, content);
      await assert.rejects(new DeviceClient(new Gateway({ discoveryFile: file })).state(), /ThorVision Desktop is not running/);
    }
    assert.deepEqual(fetches.urls, []);
  });

  it('a dead Desktop pid is "not running" with no request', async () => {
    const child = spawn(process.execPath, ['-e', '']);
    const pid = child.pid!;
    await new Promise(resolve => child.once('exit', resolve));
    const file = join(directory, 'dead.json');
    writeFileSync(file, JSON.stringify({ url: 'http://127.0.0.1:4000', ws_url: 'ws://127.0.0.1:4001', token: 't', pid }));
    await assert.rejects(new DeviceClient(new Gateway({ discoveryFile: file })).capabilities(), /ThorVision Desktop is not running/);
    assert.deepEqual(fetches.urls, []);
  });

  it('a refused connection is "not running"', async () => {
    const port = await freePort();
    const file = join(directory, 'refused.json');
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, ws_url: `ws://127.0.0.1:${port}`, token: 't', pid: process.pid }));
    await assert.rejects(new DeviceClient(new Gateway({ discoveryFile: file })).capabilities(),
      (error: GatewayError) => error.code === 'desktop_not_running');
    assert.deepEqual(fetches.urls, [`http://127.0.0.1:${port}/framelab/v1/capabilities`]);
  });

  it('refuses routes outside the gateway table, including /jpeg and /h265, before sending', async () => {
    const gateway = new Gateway({ discoveryFile: join(directory, 'absent.json') });
    for (const [method, path] of [['POST', '/jpeg'], ['POST', '/h265'], ['GET', '/framelab/v1/cameras/cam/extension'],
      ['GET', '/v1/state'], ['GET', '/framelab/v1/state?x=1'], ['PATCH', '/digital-io/outputs'], ['DELETE', '/framelab/v1/cameras/cam/extension']])
      await assert.rejects(gateway.request(method, path), (error: GatewayError) => error.code === 'unsupported_operation', `${method} ${path}`);
    assert.throws(() => gateway.openWebSocket('/framelab/v1/state'), /not a gateway WebSocket route/);
    assert.deepEqual(fetches.urls, []);
  });
});

describe('bridge through a fake gateway', () => {
  let fake: FakeGateway;
  let fetches: ReturnType<typeof watchFetch>;
  before(async () => { fake = await startGateway(); fetches = watchFetch(); });
  after(async () => {
    fetches.restore();
    await fake.close();
    // Every request of this suite went to the fake gateway on loopback.
    assert.ok(fetches.urls.length > 0);
    for (const url of fetches.urls) assert.match(url, new RegExp(`^http://127\\.0\\.0\\.1:${fake.port}/`));
  });
  beforeEach(() => fake.reset());

  it('sends the Bearer token, the loopback Host and no Origin header', async () => {
    await fake.client().capabilities();
    const [request] = fake.requests;
    assert.equal(request.headers.authorization, `Bearer ${fake.token}`);
    assert.equal(request.headers.host, `127.0.0.1:${fake.port}`);
    assert.equal(request.headers.origin, undefined);
    assert.deepEqual(fake.calls(), ['GET /framelab/v1/capabilities']);
  });

  it('after a 401 re-reads the discovery file once and retries with the new token', async () => {
    const fresh = fake.token;
    fake.writeDiscovery({ token: 'old-token' });
    fake.onUnauthorized = () => fake.writeDiscovery({ token: fresh });
    assert.equal((await fake.client().state()).cameras.cam.revision, 3);
    assert.deepEqual(fake.requests.map(request => request.authorized), [false, true]);
  });

  it('a 401 with an unchanged discovery file is "not running" and is not repeated', async () => {
    fake.writeDiscovery({ token: 'wrong-token' });
    await assert.rejects(fake.client().state(), (error: GatewayError) => error.code === 'desktop_not_running');
    assert.equal(fake.requests.length, 1);
  });

  it('passes a device_error detail to the agent unchanged', async () => {
    const detail = 'Package  3f… is not ready: “prepare” it first.\nSecond line';
    fake.handler = (request, reply) => request.path === '/framelab/v1/state' ? (reply(409, { error: 'device_error', detail }), true) : false;
    const { client } = await tools(fake.client());
    try {
      const result = await client.callTool({ name: 'get_device_capabilities', arguments: {} });
      assert.equal(result.isError, true);
      assert.equal(textOf(result), detail);
    } finally { await client.close(); }
    // The tool reads several things at once; let the other requests land before the next test counts calls.
    await new Promise(done => setTimeout(done, 200));
  });

  for (const [status, detail, words] of [
    ['done', '', /^Done: the user confirmed/],
    ['declined', 'Declined in ThorVision Desktop.', /^Declined by the user in ThorVision Desktop\. Nothing was changed\./],
    ['expired', 'Nobody confirmed this change in Desktop in time.', /^Expired: nobody confirmed/],
    ['stale', 'The analysis on this camera changed since this was proposed; nothing was changed.', /^Not applied \(stale\): the state changed/],
    ['failed', 'worker failed to start: exit 3', /^Failed after the user confirmed it in ThorVision Desktop: worker failed to start: exit 3$/],
  ] as const) {
    it(`a run proposal ending "${status}" is reported in plain words`, async () => {
      fake.proposalOutcome = { status, detail, pendingPolls: 2 };
      const outcome = await fake.client().apply('cam', 'a'.repeat(64), {}, 3, 'key-1');
      assert.equal(outcome.status, status);
      assert.match(outcome.message, words);
      if (detail && status !== 'failed') assert.ok(outcome.message.endsWith(detail));
      const calls = fake.calls();
      assert.equal(calls[0], 'PUT /framelab/v1/cameras/cam/extension');
      assert.equal(calls.filter(call => call.startsWith('PUT')).length, 1, 'the change is proposed once');
      assert.ok(calls.slice(1).every(call => /^GET \/desktop\/v1\/proposals\/[0-9a-f]{32}$/.test(call)));
      assert.equal(calls.length, 1 + 3, 'pending, confirmed, then the final status');
      assert.equal(fake.requests[0].headers['idempotency-key'], 'key-1');
      assert.deepEqual(JSON.parse(fake.requests[0].body.toString()), { digest: 'a'.repeat(64), config: {}, revision: 3 });
    });
  }

  it('stop and delete also wait for the user in Desktop', async () => {
    const device = fake.client();
    assert.equal((await device.stop('cam', 3)).status, 'done');
    assert.equal(fake.calls()[0], 'DELETE /framelab/v1/cameras/cam/extension?revision=3');
    fake.reset();
    fake.proposalOutcome = { status: 'declined', detail: '', pendingPolls: 0 };
    assert.equal((await device.cleanupExecute('plan-1')).status, 'declined');
    assert.deepEqual(fake.calls(), ['POST /framelab/v1/cleanup/execute', fake.calls()[1]]);
  });

  it('stops polling after the limit and says the outcome is unknown', async () => {
    fake.proposalOutcome = { status: 'done', detail: '', pendingPolls: 1e9 };
    const outcome = await fake.client({ proposalLimitMs: 50 }).stop('cam', 3);
    assert.equal(outcome.status, 'unknown');
    assert.match(outcome.message, /outcome is unknown/);
  });

  it('a second proposal on the same camera is refused as busy', async () => {
    fake.handler = (request, reply) => request.method === 'PUT'
      ? (reply(409, { error: 'busy', detail: 'A change on this camera is already waiting for confirmation in Desktop.' }), true) : false;
    await assert.rejects(fake.client().apply('cam', 'a'.repeat(64), {}, 3, 'k'),
      (error: GatewayError) => error.code === 'busy' && /already waiting/.test(error.detail));
  });

  it('open_control_panel focuses the FrameLab view in Desktop and starts nothing else', async () => {
    const { client } = await tools(fake.client());
    try {
      const result = JSON.parse(textOf(await client.callTool({ name: 'open_control_panel', arguments: { open_browser: true } })));
      assert.deepEqual(result, { opened: true, where: 'ThorVision Desktop' });
      assert.deepEqual(fake.calls(), ['POST /desktop/v1/focus']);
      assert.deepEqual(JSON.parse(fake.requests[0].body.toString()), { camera: 'cam' });
    } finally { await client.close(); }
    fake.reset();
    const other = await tools(fake.client(), 'gone');
    try {
      assert.deepEqual(JSON.parse(textOf(await other.client.callTool({ name: 'open_control_panel', arguments: {} }))),
        { opened: true, where: 'ThorVision Desktop' });
      assert.deepEqual(fake.requests.filter(r => r.authorized).map(r => r.body.toString()), ['{"camera":"gone"}', '{}']);
    } finally { await other.client.close(); }
  });

  it('get_control_status combines Desktop status, device state and the local candidate', async () => {
    fake.state = { cameras: { cam: { revision: 4, active: { digest: 'b'.repeat(64) }, run: { state: 'running' } } } };
    const { client } = await tools(fake.client());
    try {
      const status = JSON.parse(textOf(await client.callTool({ name: 'get_control_status', arguments: {} })));
      assert.equal(status.panel, 'ThorVision Desktop');
      assert.deepEqual(status.desktop, { version: '9.9.9', connected: true, device: 'device-host' });
      assert.equal(status.camera, 'cam');
      assert.equal(status.camera_state.revision, 4);
      assert.deepEqual(status.analyses, [{ camera: 'cam', digest: 'b'.repeat(64), state: 'running', fault: null }]);
      assert.equal(status.candidate.name, 'moving-green-box');
      assert.equal(status.preparing, false);
      assert.deepEqual(fake.calls().sort(), ['GET /desktop/v1/status', 'GET /framelab/v1/capabilities', 'GET /framelab/v1/state']);
    } finally { await client.close(); }
  });

  it('get_camera_region and get_device_capabilities read the area drawn in Desktop', async () => {
    const circle = { kind: 'circle', source: [800, 400], center: [0.5, 0.5], radiusX: 0.125, radiusY: 0.25 };
    const { client } = await tools(fake.client());
    try {
      assert.deepEqual(JSON.parse(textOf(await client.callTool({ name: 'get_camera_region', arguments: {} }))), { camera: 'cam', region: null });
      fake.regions.set('cam', circle);
      const read = JSON.parse(textOf(await client.callTool({ name: 'get_camera_region', arguments: { include_helper: true } })));
      assert.deepEqual(read.region, circle);
      assert.match(read.helper, /^"""Saved FrameLab region/);
      assert.deepEqual(JSON.parse(textOf(await client.callTool({ name: 'get_device_capabilities', arguments: {} }))).camera_region, circle);
      fake.regions.set('cam', { kind: 'circle', source: [800, 400], center: [0.5, 0.5], radiusX: 0.9, radiusY: 0.25 });
      const invalid = await client.callTool({ name: 'get_camera_region', arguments: {} });
      assert.equal(invalid.isError, true);
      assert.match(textOf(invalid), /not valid/);
      assert.ok(fake.calls().every(call => call !== 'GET /framelab/v1/cameras/cam/region'));
    } finally { await client.close(); }
  });

  it('without THORVISION_CAMERA uses the only connected camera', async () => {
    const { client } = await tools(fake.client(), '');
    try {
      assert.deepEqual(JSON.parse(textOf(await client.callTool({ name: 'get_camera_region', arguments: {} }))), { camera: 'cam', region: null });
      fake.cameras = [{ stable_id: 'cam' }, { stable_id: 'other' }];
      const result = await client.callTool({ name: 'get_camera_region', arguments: {} });
      assert.equal(result.isError, true);
      assert.match(textOf(result), /Several cameras/);
    } finally { await client.close(); }
  });

  it('get_sample_frames takes the frame Desktop shows and never opens a stream on the device', async () => {
    const { client } = await tools(fake.client());
    try {
      const result: any = await client.callTool({ name: 'get_sample_frames', arguments: {} });
      const header = JSON.parse(result.content[0].text);
      assert.deepEqual([header.kind, header.camera, header.width, header.height, header.source], ['raw', 'cam', 640, 480, 'ThorVision Desktop']);
      assert.equal(Buffer.from(result.content[1].data, 'base64').equals(JPEG), true);
      assert.deepEqual(fake.calls(), ['GET /framelab/v1/state', 'GET /desktop/v1/cameras/cam/frame']);
      assert.equal(fake.upgrades.length, 0);
    } finally { await client.close(); }
  });

  it('several frames are taken spaced in time', async () => {
    const { context } = await tools(fake.client());
    const started = Date.now();
    const result = await sampleFrames(context, 3, 40);
    assert.ok(Date.now() - started >= 80);
    assert.equal(result.content.filter(item => item.type === 'image').length, 3);
    assert.equal(fake.calls().filter(call => call === 'GET /desktop/v1/cameras/cam/frame').length, 3);
  });

  it('frame_unavailable is explained without an image', async () => {
    fake.frames.set('cam', null);
    const { client } = await tools(fake.client());
    try {
      const result: any = await client.callTool({ name: 'get_sample_frames', arguments: {} });
      assert.notEqual(result.isError, true);
      assert.equal(result.content.length, 1);
      assert.match(result.content[0].text, /^Desktop has no current frame from this camera\./);
    } finally { await client.close(); }
  });

  it('a running analysis shows its processed preview through the gateway relay', async () => {
    fake.state = { cameras: { cam: { revision: 4, active: { digest: 'b'.repeat(64) }, run: { state: 'running' } } } };
    fake.preview = tvp1({ kind: 'processed', frame: { camera: 'cam', sequence: '1' }, width: 640, height: 480 });
    const { client } = await tools(fake.client());
    try {
      const result: any = await client.callTool({ name: 'get_sample_frames', arguments: {} });
      assert.equal(JSON.parse(result.content[0].text).kind, 'processed');
      assert.equal(fake.upgrades.length, 1);
      const [upgrade] = fake.upgrades;
      assert.equal(upgrade.path, '/framelab/v1/cameras/cam/preview');
      assert.equal(upgrade.authorized, true);
      assert.deepEqual([...upgrade.query.keys()], ['access_token']);
      assert.ok(!fake.calls().includes('GET /desktop/v1/cameras/cam/frame'));
    } finally { await client.close(); }
  });

  it('the dependency proxy of a job opens through the gateway with both tokens', async () => {
    const digest = 'c'.repeat(64);
    let polls = 0;
    fake.handler = (request, reply) => {
      if (request.path === `/framelab/v1/packages/${digest}/prepare`) return reply(200, { id: 'd'.repeat(32), state: 'running', proxy_token: 'proxy_TOKEN-1' }), true;
      if (request.path === `/framelab/v1/jobs/${'d'.repeat(32)}`) return reply(200, { id: 'd'.repeat(32), state: ++polls > 1 ? 'succeeded' : 'running' }), true;
      return false;
    };
    const result = await fake.client().job('prepare', digest, 10000, { download: 'proxy' });
    assert.equal(result.state, 'succeeded');
    assert.equal(fake.upgrades.length, 1);
    assert.equal(fake.upgrades[0].path, `/framelab/v1/jobs/${'d'.repeat(32)}/proxy`);
    assert.equal(fake.upgrades[0].query.get('token'), 'proxy_TOKEN-1');
    assert.equal(fake.upgrades[0].query.get('access_token'), fake.token);
    assert.equal(fake.requests[0].headers['content-type'], 'application/json');
  });

  it('uploads packages as application/octet-stream', async () => {
    fake.handler = (request, reply) => request.path === '/framelab/v1/packages' && request.method === 'POST'
      ? (reply(200, { digest: 'e'.repeat(64) }), true) : false;
    await fake.client().upload(Buffer.from('archive'));
    assert.equal(fake.requests[0].headers['content-type'], 'application/octet-stream');
  });

  it('a HIGH digital output write that fails is sent once and never retried', async () => {
    fake.digitalIO = dio;
    for (const [status, code] of [[504, 'device_unreachable'], [409, 'device_error'], [503, 'not_connected']] as const) {
      fake.handler = (request, reply) => request.method === 'PUT'
        ? (reply(status, { error: code, detail: 'The device did not answer; the outcome of this change is uncertain.' }), true) : false;
      const { client } = await tools(fake.client());
      try {
        const result = await client.callTool({ name: 'set_digital_outputs', arguments: { mask: 2, values: 2 } });
        assert.equal(result.isError, true);
        assert.equal(JSON.parse(textOf(result)).retried, false);
        assert.equal(fake.calls().filter(call => call === 'PUT /digital-io/outputs').length, 1, `${status}`);
      } finally { await client.close(); fake.requests.length = 0; }
    }
  });

  it('a HIGH write after a Desktop restart is delivered exactly once', async () => {
    fake.digitalIO = dio;
    let puts = 0;
    fake.handler = (request, reply) => {
      if (request.method === 'GET' && request.path === '/digital-io') {
        // Desktop restarts after the status read: the old token is refused (nothing is forwarded)
        // and the new discovery file appears when that refusal happens.
        fake.token = 'token-after-restart';
        fake.onUnauthorized = () => fake.writeDiscovery();
        return false;
      }
      if (request.method !== 'PUT') return false;
      puts++;
      const body = JSON.parse(request.body.toString());
      reply(200, { ...dio, output_revision: '8', output_bits: 2, request_id: body.request_id, confirmed: true,
        confirmed_output_bits: 2, command_sequence: 1, confirmed_at_monotonic_ns: '1' });
      return true;
    };
    const { client } = await tools(fake.client());
    try {
      const result = await client.callTool({ name: 'set_digital_outputs', arguments: { mask: 2, values: 2 } });
      assert.notEqual(result.isError, true, textOf(result));
      assert.equal(puts, 1);
      assert.deepEqual(fake.requests.map(r => `${r.authorized} ${r.method}`), ['true GET', 'false PUT', 'true PUT']);
    } finally { await client.close(); }
  });
});

describe('with ThorVision Desktop absent', () => {
  it('every device tool says Desktop is not running and makes no network call', async () => {
    const fetches = watchFetch();
    const directory = mkdtempSync(join(tmpdir(), 'tv-absent-'));
    const device = new DeviceClient(new Gateway({ discoveryFile: join(directory, 'framelab-gateway.json') }));
    const { client } = await tools(device);
    try {
      for (const [name, args] of [
        ['get_device_capabilities', {}], ['get_sample_frames', {}], ['get_camera_region', {}], ['open_control_panel', {}],
        ['get_control_status', {}], ['get_digital_io', {}], ['set_digital_outputs', { mask: 2, values: 2 }],
        ['test_candidate', {}], ['prepare_extension', {}], ['prepare_dependencies', {}],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        assert.equal(result.isError, true, name);
        assert.match(textOf(result), /ThorVision Desktop is not running/, name);
      }
      const local = await client.callTool({ name: 'validate_extension', arguments: {} });
      assert.notEqual(local.isError, true, 'local tools keep working');
      assert.deepEqual(fetches.urls, []);
    } finally { fetches.restore(); await client.close(); }
  });
});
