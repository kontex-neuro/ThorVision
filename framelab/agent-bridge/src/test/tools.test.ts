// Package digests (parity with thorvision_sdk.package) and the ThorVision MCP tools against a fake gateway.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SDK_SNAPSHOT } from '../adapters/common.js';
import { DeviceClient } from '../device.js';
import { DEVICE_URL_REJECTED, Gateway } from '../gateway.js';
import type { CameraRegion } from '../camera-region.js';
import { contentDigest, draftRevision, packTarGz, packageDigest, pythonJson, satisfies, seal, sourcePromptOf, validateManifest } from '../package.js';
import { contextFromEnvironment, createServer as createTools, projectPath, sealCandidate, type ToolContext } from '../tools/server.js';
import { endBridgeTurn, startBridgeTurn } from '../authoring-prompt.js';
import { startGateway, type FakeGateway } from './fake-gateway.js';

const EXAMPLE = join(SDK_SNAPSHOT, 'examples', 'moving_green_box');

/** Minimal ustar reader for checking what the device receives. */
function untar(archive: Buffer): Map<string, Buffer> {
  const data = gunzipSync(archive);
  const files = new Map<string, Buffer>();
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start: number, length: number) => header.subarray(start, start + length).toString().replace(/\0.*$/s, '');
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join('/');
    const size = Number.parseInt(field(124, 12), 8);
    let checksum = 0;
    header.forEach((byte, index) => (checksum += index >= 148 && index < 156 ? 32 : byte));
    assert.equal(Number.parseInt(field(148, 8), 8), checksum, `${name} header checksum`);
    files.set(name, data.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

describe('package digests', () => {
  it('match the digests sealed by the Python SDK', () => {
    const manifest = JSON.parse(readFileSync(join(EXAMPLE, 'manifest.json'), 'utf8'));
    assert.equal(contentDigest(EXAMPLE), manifest.content_digest);
    assert.equal(packageDigest(EXAMPLE), '17e4cd7d3dd6c60eab44c75d2267c07500688973304425f4726b57912ef07fbe');
  });

  it('re-sealing reproduces the Python manifest bytes, and any edit changes the digest', () => {
    const copy = mkdtempSync(join(tmpdir(), 'tv-pkg-'));
    cpSync(EXAMPLE, copy, { recursive: true });
    assert.equal(seal(copy), packageDigest(EXAMPLE));
    writeFileSync(join(copy, 'processor.py'), readFileSync(join(copy, 'processor.py'), 'utf8') + '\n# edit\n');
    assert.notEqual(seal(copy), packageDigest(EXAMPLE));
    assert.equal(pythonJson({ b: [1, 'é'], a: {} }), '{\n  "a": {},\n  "b": [\n    1,\n    "\\u00e9"\n  ]\n}');
  });

  it('validates manifests like the device and packs a tar the device can read', () => {
    assert.deepEqual(validateManifest(EXAMPLE, '0.1.0').problems, []);
    assert.match(validateManifest(EXAMPLE, '0.2.0').problems.join(), /requires SDK/);
    assert.ok(satisfies('0.1.5', '>=0.1,<0.2') && !satisfies('0.2', '>=0.1,<0.2'));
    const files = untar(packTarGz(EXAMPLE));
    assert.deepEqual([...files.keys()].sort(), ['config.schema.json', 'manifest.json', 'processor.py']);
    assert.deepEqual(files.get('manifest.json'), readFileSync(join(EXAMPLE, 'manifest.json')));
  });
});

describe('ThorVision MCP tools', () => {
  let fake: FakeGateway;
  const uploads: Map<string, Buffer>[] = [];
  let jobFailure: { report: Record<string, unknown>; error?: string } | undefined;
  const jobs = new Map<string, { digest: string; polls: number }>();

  before(async () => {
    fake = await startGateway();
  });
  beforeEach(() => {
    fake.reset();
    fake.cameras = [{ stable_id: 'cam', name: 'Overhead' }, { stable_id: 'second', name: 'Side' }];
    fake.handler = (request, reply) => {
      const path = request.path;
      if (path === '/framelab/v1/packages' && request.method === 'GET') {
        const packages = new Map(uploads.map(files => {
          const bytes = files.get('manifest.json')!;
          const digest = createHash('sha256').update(bytes).digest('hex');
          return [digest, { digest, manifest: JSON.parse(bytes.toString('utf8')) }];
        }));
        reply(200, { packages: [...packages.values()] });
        return true;
      }
      if (path === '/framelab/v1/packages' && request.method === 'POST') {
        assert.equal(request.headers['content-type'], 'application/octet-stream');
        const files = untar(request.body);
        uploads.push(files);
        reply(200, { digest: createHash('sha256').update(files.get('manifest.json')!).digest('hex'), manifest: {} });
        return true;
      }
      const test = /^\/framelab\/v1\/packages\/([0-9a-f]{64})\/(test|prepare)$/.exec(path);
      if (test) {
        jobs.set('a'.repeat(32), { digest: test[1], polls: 0 });
        reply(200, { id: 'a'.repeat(32), kind: test[2], digest: test[1], state: 'running' });
        return true;
      }
      const job = /^\/framelab\/v1\/jobs\/([0-9a-f]{32})$/.exec(path);
      if (job && jobs.has(job[1])) {
        const entry = jobs.get(job[1])!;
        const done = ++entry.polls > 1;
        if (done && jobFailure) reply(200, { id: job[1], state: 'failed', ...jobFailure });
        else reply(200, { id: job[1], state: done ? 'succeeded' : 'running', report: done ? { passed: true, digest: entry.digest, frames: 12 } : undefined });
        return true;
      }
      return false;
    };
  });

  after(() => fake.close());

  async function connect(savedProject = false): Promise<{ client: Client; context: ToolContext }> {
    const workspace = mkdtempSync(join(tmpdir(), 'tv-tools-'));
    mkdirSync(join(workspace, 'package'));
    if (savedProject) cpSync(EXAMPLE, join(workspace, 'package'), { recursive: true });
    const context: ToolContext = { workspace, camera: 'cam', device: fake.client(), snapshot: SDK_SNAPSHOT };
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createTools(context).connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    return { client, context };
  }

  const textOf = (result: any) => result.content.map((item: any) => item.text).join('');

  it('exposes exactly the common tool set', async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, ['get_camera_region', 'get_control_status', 'get_device_capabilities', 'get_digital_io', 'get_sample_frames', 'get_sdk_contract', 'get_validation_report',
      'open_control_panel', 'prepare_dependencies', 'prepare_extension', 'read_project', 'set_digital_outputs', 'test_candidate', 'validate_extension', 'write_project']);
    assert.match(textOf(await client.callTool({ name: 'get_sdk_contract', arguments: {} })), /schema digest 34a34e64/);
    assert.match(textOf(await client.callTool({ name: 'get_device_capabilities', arguments: {} })), /aarch64/);
    assert.match(client.getInstructions() ?? '', /The FrameLab panel is in ThorVision Desktop/);
    assert.match(client.getInstructions() ?? '', /Run, switch, stop and delete .* confirmed by the user in ThorVision Desktop/);
    await client.close();
  });

  it('keeps the argument schemas of the panel tools', async () => {
    const { client } = await connect();
    const tools = (await client.listTools()).tools;
    const panel = tools.find(tool => tool.name === 'open_control_panel')!;
    assert.deepEqual(Object.keys(panel.inputSchema.properties ?? {}).sort(), ['device_status', 'open_browser']);
    for (const name of ['open_browser', 'device_status']) assert.equal((panel.inputSchema.properties as any)[name].type, 'boolean');
    const region = tools.find(tool => tool.name === 'get_camera_region')!;
    assert.deepEqual(Object.keys(region.inputSchema.properties ?? {}), ['include_helper']);
    await client.close();
  });

  it('reads the selected camera boundary from Desktop on demand, including edits and clearing', async () => {
    const { client, context } = await connect();
    const circle: CameraRegion = { kind: 'circle', source: [800, 400], center: [0.5, 0.5], radiusX: 0.125, radiusY: 0.25 };
    const get = async () => JSON.parse(textOf(await client.callTool({ name: 'get_camera_region', arguments: {} })));
    try {
      assert.deepEqual(await get(), { camera: 'cam', region: null });
      fake.regions.set('cam', circle);
      assert.deepEqual(await get(), { camera: 'cam', region: circle });
      const capabilities = JSON.parse(textOf(await client.callTool({ name: 'get_device_capabilities', arguments: {} })));
      assert.deepEqual(capabilities.camera_region, circle);
      context.camera = 'second';
      assert.deepEqual(await get(), { camera: 'second', region: null });
      context.camera = 'unknown';
      const unknown = await client.callTool({ name: 'get_camera_region', arguments: {} });
      assert.equal(unknown.isError, true);
      assert.match(textOf(unknown), /not in the current camera list/);
      context.camera = 'cam';
      fake.regions.delete('cam');
      assert.deepEqual(await get(), { camera: 'cam', region: null });
    } finally { await client.close(); }
  });

  it('executes the returned Python helper in an SDK callback against source pixels, borders and camera/aspect changes', async t => {
    const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const probe = spawnSync(python, ['--version']);
    if (probe.error && 'code' in probe.error && probe.error.code === 'ENOENT') return t.skip('Python is required for the SDK callback fixture');
    assert.equal(probe.status, 0, String(probe.error || probe.stderr));
    const { client, context } = await connect(true);
    const shapes: {name: string; region: CameraRegion}[] = [
      {name: 'circle', region: { kind: 'circle', source: [800, 400], center: [0.5, 0.5], radiusX: 0.125, radiusY: 0.25 }},
      {name: 'rectangle', region: { kind: 'polygon', source: [800, 400], points: [[0.4, 0.2], [0.7, 0.2], [0.7, 0.7], [0.4, 0.7]] }},
      {name: 'square', region: { kind: 'polygon', source: [800, 400], points: [[0.4, 0.3], [0.6, 0.3], [0.6, 0.7], [0.4, 0.7]] }},
    ];
    const directory = join(context.workspace, 'package');
    const versionDigests = new Set<string>();
    try {
      for (const {name,region} of shapes) {
        fake.regions.set('cam', region);
        const result = await client.callTool({ name: 'get_camera_region', arguments: { include_helper: true } });
        const boundary = JSON.parse(textOf(result));
        assert.deepEqual(boundary.region, region);
        const write = await client.callTool({name:'write_project',arguments:{path:'framelab_region.py',content:boundary.helper}});
        assert.ok(!write.isError, textOf(write));
        const digest = seal(directory);
        assert.ok(!versionDigests.has(digest), 'Saving a different helper changes the candidate identity');
        versionDigests.add(digest);
        fake.regions.delete('cam');
        assert.deepEqual(JSON.parse(textOf(await client.callTool({name:'get_camera_region',arguments:{}}))), {camera:'cam',region:null});
        assert.equal(seal(directory),digest, 'Clearing the area in Desktop does not modify the saved package');
        const script = join(import.meta.dirname, '..', '..', 'src', 'test', 'region-callback.py');
        const check = spawnSync(python, ['-B', script, directory, name], {
          encoding: 'utf8', env: { ...process.env, PYTHONPATH: SDK_SNAPSHOT },
        });
        assert.equal(check.status, 0, check.stderr || String(check.error));
      }
    } finally { await client.close(); }
  });

  it('confines files to the extension project', async () => {
    const { client, context } = await connect();
    for (const path of ['../escape.py', '..\\escape.py', 'C:/Windows/x', '/etc/passwd']) {
      const result: any = await client.callTool({ name: 'write_project', arguments: { path, content: 'x' } });
      assert.ok(result.isError, path);
    }
    writeFileSync(join(context.workspace, 'secret.txt'), 'secret');
    try {
      symlinkSync(join(context.workspace, 'secret.txt'), join(context.workspace, 'package', 'link.txt'));
      assert.throws(() => projectPath(context, 'link.txt'), /links are not allowed/);
    } catch (error) {
      if ((error as any).code !== 'EPERM') throw error;  // Creating links needs privileges on Windows.
    }
    await client.close();
  });

  it('writes, validates and tests a candidate; the report binds to the exact digest', async () => {
    const { client, context } = await connect();
    for (const name of ['manifest.json', 'processor.py', 'config.schema.json']) {
      const content = name === 'manifest.json'
        ? JSON.stringify({ ...JSON.parse(readFileSync(join(EXAMPLE, name), 'utf8')), content_digest: undefined })
        : readFileSync(join(EXAMPLE, name), 'utf8');
      assert.ok(!(await client.callTool({ name: 'write_project', arguments: { path: name, content } }) as any).isError);
    }
    assert.match(textOf(await client.callTool({ name: 'read_project', arguments: { path: '' } })), /processor.py/);
    const validated = JSON.parse(textOf(await client.callTool({ name: 'validate_extension', arguments: {} })));
    assert.equal(validated.digest, packageDigest(join(context.workspace, 'package')));
    const report = JSON.parse(textOf(await client.callTool({ name: 'test_candidate', arguments: {} })));
    assert.deepEqual([report.state, report.passed, report.digest], ['succeeded', true, validated.digest]);
    assert.equal(uploads.at(-1)!.get('processor.py')!.toString(), readFileSync(join(EXAMPLE, 'processor.py'), 'utf8'));
    assert.deepEqual(fake.calls().slice(0, 2), ['POST /framelab/v1/packages', `POST /framelab/v1/packages/${validated.digest}/test`]);
    const reports = JSON.parse(textOf(await client.callTool({ name: 'get_validation_report', arguments: { digest: validated.digest } })));
    assert.equal(reports[0].digest, validated.digest);
    await client.callTool({ name: 'write_project', arguments: { path: 'processor.py', content: '# changed\n' } });
    assert.notEqual(JSON.parse(textOf(await client.callTool({ name: 'validate_extension', arguments: {} }))).digest, validated.digest);
    await client.close();
  });

  it('preserves the exact original submission across versions and retries without copying it into legacy revisions', async () => {
    const { client, context } = await connect(true);
    const first = '  Keep spaces.\n繪製圓形 🐁\n';
    const next = 'Modify just this version.\n\n';
    const write = (content: string, prompt?: string) => client.callTool({ name: 'write_project',
      arguments: { path: 'processor.py', content, submitted_prompt: prompt } });
    const prepare = async (prompt?: string) => {
      const value = await client.callTool({ name: 'prepare_extension', arguments: { submitted_prompt: prompt } });
      assert.ok(!value.isError, textOf(value)); return JSON.parse(textOf(value)).digest;
    };
    // The prompt the device received with the uploaded package of this digest.
    const inspect = (digest: string) => {
      const files = uploads.findLast(item => createHash('sha256').update(item.get('manifest.json')!).digest('hex') === digest);
      assert.ok(files, digest);
      return sourcePromptOf(JSON.parse(files.get('manifest.json')!.toString('utf8')));
    };
    const base = readFileSync(join(EXAMPLE, 'processor.py'), 'utf8');
    try {
      const legacy = await prepare('Do not label a pre-existing package just by testing it.');
      assert.equal(inspect(legacy), null);
      await write(base + '\n# revision A\n');
      const a = await prepare(first);
      assert.deepEqual(inspect(a), { text: first, origin: 'agent_tool' });
      assert.equal(await prepare('A different prompt-only retry'), a);
      await write(base + '\n# revision B\n', next);
      const b = await prepare();
      assert.notEqual(a, b);
      assert.deepEqual(inspect(b), { text: next, origin: 'agent_tool' });
      assert.deepEqual(inspect(a), { text: first, origin: 'agent_tool' });
      await write(base + '\n# unattributed\n');
      const c = await prepare();
      assert.equal(inspect(c), null);
      const manifest = JSON.parse(readFileSync(join(context.workspace, 'package', 'manifest.json'), 'utf8'));
      manifest.framelab_prompt = { origin: 'claude', text: 'invented', revision: draftRevision(join(context.workspace, 'package')) };
      assert.ok((await client.callTool({ name: 'write_project', arguments: { path: 'manifest.json', content: JSON.stringify(manifest) } })).isError);
    } finally { await client.close(); }
  });

  it('binds the bridge’s own edited revision and excludes another session or an unobserved replacement', async () => {
    const {client,context} = await connect(true);
    const root = join(context.workspace, 'package'), path = join(root, 'processor.py');
    const id = randomUUID(), other = randomUUID(), text = ' Exact bridge text\n';
    const base = readFileSync(path, 'utf8');
    context.authoringSession = id;
    const prompt = () => sourcePromptOf(JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')));
    const run = (session: string) => sealCandidate({...context, authoringSession:session, lastWrite:undefined});
    startBridgeTurn(context.workspace,id,{text,baseline:draftRevision(root)});
    startBridgeTurn(context.workspace,other,{text:'Other session',baseline:draftRevision(root)});
    try {
      await client.callTool({name:'write_project',arguments:{path:'processor.py',content:base+'# mine',submitted_prompt:'agent paraphrase'}});
      run(other); assert.equal(prompt(),null);
      run(id); assert.deepEqual(prompt(),{text,origin:'bridge'});
      writeFileSync(path,base+'# another writer');
      run(id); assert.equal(prompt(),null);
      endBridgeTurn(context.workspace,id);
      startBridgeTurn(context.workspace,id,{text:'No edits in this new turn',baseline:draftRevision(root)});
      writeFileSync(path,base+'# mine');
      run(id); assert.equal(prompt(),null);
    } finally { endBridgeTurn(context.workspace,id); endBridgeTurn(context.workspace,other); await client.close(); }
  });

  it('preserves preparation and test errors in tool responses and saved reports', async () => {
    const { client, context } = await connect();
    cpSync(EXAMPLE, join(context.workspace, 'package'), { recursive: true });
    const checksumError = `model yolo11n checksum mismatch: expected ${'0'.repeat(64)}, received ${'a'.repeat(64)}`;
    try {
      const original = 'Prepare this exact changed callback';
      const processor = readFileSync(join(EXAMPLE, 'processor.py'), 'utf8');
      await client.callTool({ name: 'write_project', arguments: { path:'processor.py', content:processor + '\n# provenance failure fixture', submitted_prompt:original } });
      for (const [tool, kind, error] of [
        ['prepare_dependencies', 'prepare', checksumError],
        ['test_candidate', 'test', 'package environment is not prepared'],
      ]) {
        jobFailure = { report: { passed: false, error } };
        const result: any = await client.callTool({ name: tool, arguments: {} });
        assert.equal(result.isError, true);
        const report = JSON.parse(textOf(result));
        assert.equal(report.error, error);
        const saved = JSON.parse(readFileSync(join(context.workspace, 'history', 'reports', `${report.digest}.${kind}.json`), 'utf8'));
        assert.equal(saved.error, error);
        const history = JSON.parse(textOf(await client.callTool({ name: 'get_validation_report', arguments: { digest: report.digest } })));
        assert.equal(history.find((entry: any) => entry.kind === kind).error, error);
      }
      jobFailure = { report: { passed: false }, error: 'preparation job cancelled' };
      const result = JSON.parse(textOf(await client.callTool({ name: 'prepare_dependencies', arguments: {submitted_prompt:'An unrelated retry'} })));
      assert.equal(result.error, 'preparation job cancelled');
      assert.deepEqual(sourcePromptOf(JSON.parse(uploads.at(-1)!.get('manifest.json')!.toString('utf8'))),
        {text:original,origin:'agent_tool'});
    } finally {
      jobFailure = undefined;
      await client.close();
    }
  });

  it('reports a missing ThorVision Desktop as a tool error instead of throwing', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'tv-tools-'));
    const device = new DeviceClient(new Gateway({ discoveryFile: join(workspace, 'no-gateway.json') }));
    const context: ToolContext = { workspace, camera: 'cam', device, snapshot: SDK_SNAPSHOT };
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createTools(context).connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    const result: any = await client.callTool({ name: 'get_device_capabilities', arguments: {} });
    assert.ok(result.isError);
    assert.match(textOf(result), /^ThorVision Desktop is not running\./);
    await client.close();
  });

  it('refuses a leftover device address in the environment', () => {
    const saved = { ...process.env };
    try {
      process.env.THORVISION_WORKSPACE = mkdtempSync(join(tmpdir(), 'tv-env-'));
      for (const name of ['THORVISION_FRAMELAB_URL', 'THORVISION_EXTENSIONS_URL']) {
        delete process.env.THORVISION_FRAMELAB_URL; delete process.env.THORVISION_EXTENSIONS_URL;
        process.env[name] = 'http://127.0.0.1:1/framelab';
        assert.throws(() => contextFromEnvironment(), (error: Error) => error.message === DEVICE_URL_REJECTED);
      }
      delete process.env.THORVISION_FRAMELAB_URL; delete process.env.THORVISION_EXTENSIONS_URL;
      assert.equal(contextFromEnvironment().device instanceof DeviceClient, true);
    } finally {
      for (const name of ['THORVISION_WORKSPACE', 'THORVISION_FRAMELAB_URL', 'THORVISION_EXTENSIONS_URL']) {
        if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
      }
    }
  });
});
