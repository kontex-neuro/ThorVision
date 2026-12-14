// ThorVision tools for every agent, served over MCP stdio by the provider runtime's MCP client.
//
// Environment: THORVISION_WORKSPACE (extension project), THORVISION_CAMERA, THORVISION_SDK_SNAPSHOT,
// THORVISION_GATEWAY_FILE (tests only). The device is reached only through ThorVision Desktop
// (gateway.ts). Agents edit only <workspace>/package; activation is not a tool: run, switch, stop
// and delete are confirmed by the user in ThorVision Desktop.
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DeviceClient } from '../device.js';
import { DEVICE_URL_REJECTED, GatewayError } from '../gateway.js';
import { deviceReadiness } from '../device-readiness.js';
import { contentDigest, draftRevision, packageDigest, packTarGz, packageFiles, projectFingerprint, seal, submittedPrompt, validateManifest, type SourcePrompt } from '../package.js';
import { bridgeEdited, currentBridgeTurn, recordBridgeEdit } from '../authoring-prompt.js';
import { regionCallback } from './region-callback.js';
import { DIGITAL_IO_INSTRUCTIONS, registerDigitalIOTools } from '../digital-io.js';
import { demoAuthoringInstructions, loadDemoCatalog, restoreDemo } from '../demos.js';

const MAX_FILE_BYTES = 1 << 20;
const MAX_FILES = 200;

export interface ToolContext {
  workspace: string;
  camera: string;
  device: DeviceClient;
  snapshot: string;
  authoringSession?: string;
  nativeTurn?: { text: string; baseline?: string };
  lastWrite?: { revision?: string; prompt?: SourcePrompt };
}

export const DESKTOP_INSTRUCTIONS = [
  'The FrameLab panel is in ThorVision Desktop; open_control_panel brings it to the front there. These tools reach the device only through ThorVision Desktop.',
  'If a tool answers that ThorVision Desktop is not running, ask the user to start ThorVision Desktop and connect the device there; never ask for a device address, SSH or another route.',
  'Run, switch, stop and delete of an analysis are confirmed by the user in ThorVision Desktop; you cannot do them. Tell the user the tested analysis is ready to run from the FrameLab panel.',
  'Camera frames come from what ThorVision Desktop shows; areas are drawn in ThorVision Desktop.',
].join(' ');

/** The camera the tools work on: THORVISION_CAMERA, else the camera Desktop reports as selected,
 * else the only camera of the device. */
export async function selectedCamera(context: ToolContext): Promise<string> {
  if (context.camera) return context.camera;
  const status = await context.device.desktopStatus();
  if (typeof status?.camera === 'string' && status.camera) return status.camera;
  const cameras = (await context.device.cameras()).filter(item => typeof item?.stable_id === 'string' && item.stable_id);
  if (cameras.length === 1) return cameras[0].stable_id;
  throw new Error(cameras.length ? 'Several cameras are connected. Ask the user which camera to use and set it for this FrameLab session.'
    : 'No camera is connected to the device in ThorVision Desktop.');
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Frames of the camera. While an analysis runs there, the processed preview (through the gateway's
 * preview relay) is tried first; otherwise, or without one, frames are what Desktop shows. Several
 * frames are taken spacingMs apart. Never starts a capture on the device. */
export async function sampleFrames(context: ToolContext, count = 1, spacingMs = 1000): Promise<Result> {
  const camera = await selectedCamera(context);
  const state = await context.device.state().catch(() => null);
  const running = !!state?.cameras?.[camera]?.active && state.cameras[camera].run?.state !== 'faulted';
  const content: Content[] = [];
  for (let index = 0; index < count; index++) {
    if (index) await sleep(spacingMs);
    if (running) {
      const processed = await context.device.previewFrame(camera);
      if (processed) {
        content.push({ type: 'text', text: JSON.stringify(processed.header) },
          { type: 'image', data: processed.jpeg.toString('base64'), mimeType: 'image/jpeg' });
        continue;
      }
    }
    try {
      const frame = await context.device.frame(camera);
      content.push({ type: 'text', text: JSON.stringify({ kind: 'raw', camera, source: 'ThorVision Desktop',
        width: frame.width, height: frame.height, received_at: frame.receivedAt }) },
      { type: 'image', data: frame.jpeg.toString('base64'), mimeType: 'image/jpeg' });
    } catch (error) {
      if (!(error instanceof GatewayError && error.code === 'frame_unavailable')) throw error;
      content.push({ type: 'text', text: `${error.detail} Check in ThorVision Desktop that this camera is connected and showing video. `
        + 'Device tests use a deterministic fixture, not these camera frames.' });
    }
  }
  return { content };
}

/** Explicit text is eligible only for a revision this tool instance actually edited. Host
 * messages are taken from the active turn, and can never re-label the turn's initial revision. */
export function sealCandidate(context: ToolContext): string {
  const directory = projectPath(context, '');
  const revision = draftRevision(directory);
  let prompt: SourcePrompt | undefined;
  const session = context.authoringSession;
  const bridge = currentBridgeTurn(context.workspace, session);
  if (context.nativeTurn) {
    if (revision && revision !== context.nativeTurn.baseline && context.lastWrite?.revision === revision)
      prompt = { text: context.nativeTurn.text, origin: 'claude' };
  } else if (session && bridge) {
    if (revision && revision !== bridge.baseline && bridgeEdited(context.workspace, session, bridge.id, revision))
      prompt = { text: bridge.text, origin: 'bridge' };
  } else if (!session && revision && context.lastWrite?.revision === revision) prompt = context.lastWrite.prompt;
  if (prompt && loadDemoCatalog()?.options.some(demo => demo.digest === revision)) prompt = undefined;
  return seal(directory, prompt);
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };
type Progress = (message: string) => void;

const text = (value: unknown, isError = false): Result => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  ...(isError ? { isError } : {}),
});

/** Resolves a workspace-relative path inside <workspace>/package, refusing escapes and links. */
export function projectPath(context: ToolContext, path: string): string {
  const root = resolve(context.workspace, 'package');
  // A backslash separates folders on every platform here, so '..\\x' cannot escape on Linux or macOS.
  path = path.replace(/\\/g, '/');
  if (isAbsolute(path) || /^[a-zA-Z]:/.test(path)) throw new Error('paths are relative to the extension project');
  const target = resolve(root, normalize(path || '.'));
  if (target !== root && !target.startsWith(root + sep)) throw new Error(`${path}: outside the extension project`);
  let current = root;
  for (const part of relative(root, target).split(sep).filter(Boolean)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error(`${path}: links are not allowed`);
  }
  return target;
}

function record(context: ToolContext, entry: Record<string, unknown>): void {
  const history = join(context.workspace, 'history');
  mkdirSync(history, { recursive: true });
  appendFileSync(join(history, 'log.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...entry }) + '\n');
}

function saveReport(context: ToolContext, digest: string, report: unknown): void {
  const reports = join(context.workspace, 'history', 'reports');
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, `${digest}.json`), JSON.stringify(report, null, 2));
}

function sdkVersion(context: ToolContext): string {
  return JSON.parse(readFileSync(join(context.snapshot, 'SNAPSHOT.json'), 'utf8')).sdk_version;
}

export function sdkContract(context: ToolContext): string {
  const snapshot = JSON.parse(readFileSync(join(context.snapshot, 'SNAPSHOT.json'), 'utf8'));
  const read = (path: string) => readFileSync(join(context.snapshot, path), 'utf8');
  const demoInstructions = demoAuthoringInstructions();
  return [
    ...(demoInstructions ? [demoInstructions, ''] : []),
    `# ThorVision analytics SDK ${snapshot.sdk_version} (schema digest ${snapshot.schema_digest})`,
    'Write a Python package in the extension project (read_project / write_project). It needs manifest.json',
    '(schema thorvision.package/1, name, version, sdk requirement such as ">=0.1,<0.2", entrypoint "processor:Processor")',
    'and the processor module. The class implements setup(context, config), process(frame) -> FrameResult and close().',
    'process() runs on the device in an isolated worker: no network, no device or file access beyond its package',
    'and a private /tmp, 2 s per call, 60 s setup, on frames fitted within 640x480. Read the advertised processing rate and resource limits; target_fps 0 means unlimited. Return drawings in',
    'source-image pixels (use frame.transform.box_to_source for processing-image boxes). Check device capabilities.',
    'get_sample_frames can inspect the live camera before a callback is prepared. Its header kind is raw for unannotated camera video or processed for the running callback output; previewing never activates an analysis.',
    'For an analysis using the operator’s drawn region, call get_camera_region with include_helper=true. Write its helper as framelab_region.py in the new candidate. Compare its camera and region with any copied prompt. If they differ, confirm the intended boundary. Use applies_to(frame) before region-dependent output; ask the operator to review a changed camera or aspect ratio.',
    'Pass source-pixel points to contains_source_point(frame, x, y). Convert a processing-image point with frame.transform.to_source(x, y). A circle has separate horizontal and vertical fractions relative to the original width and height. Region changes take effect in a newly prepared candidate.',
    'Declare external dependencies in manifest.dependencies and finish edits with prepare_extension.',
    'When the host does not capture the current authoring turn, pass the exact user-authored submission to prepare_extension as submitted_prompt. Preserve it verbatim. If the original is unavailable, omit the field. Templates, generated instructions, conversation history and summaries cannot substitute for a submission.',
    'This single preparation stage validates, automatically reuses compatible dependencies and runs the device test.',
    'Users describe the desired behavior; do not require them to request reuse, validation, testing or device connection.',
    'When needed, the device resolves/downloads wheels through a temporary PC proxy,',
    'then installs verified files offline in its own environment. V1 supports PyPI wheels only: no source builds, URLs, pip options',
    'or environment markers in requirements.',
    'If capabilities.preparation.environment_reuse.supported is true, preparation automatically reuses',
    'a compatible exact dependency/model lock for callback-only revisions, without duplicating the environment.',
    'Every revised callback still needs a fresh test; a cached environment does not make its test pass.',
    'Model declarations need name, path beneath models/, source HTTPS URL,',
    'sha256 and license. Official Ultralytics GitHub release assets are supported model sources. Read weights from',
    'context["package_dir"] / the declared relative model path. Never download or install inside setup/process.',
    'A checksum mismatch reports the downloaded checksum; confirm the intended official asset before correcting its declaration.',
    'Preparation may fail on size, native-library, ABI or resource limits; report the actual failure without fake detections.',
    'Call prepare_extension after the final edit, then read its report. Do not run redundant tests after it passes.',
    'You cannot activate a package: tell the',
    'user the tested digest, and they review the preview and press Apply in ThorVision.',
    '',
    '## README.md',
    read('README.md'),
    '## thorvision_sdk/contract.py',
    read('thorvision_sdk/contract.py'),
    '## thorvision_sdk/validate.py (limits)',
    read('thorvision_sdk/validate.py'),
    '## Example: examples/moving_green_box',
    read('examples/moving_green_box/manifest.json'),
    read('examples/moving_green_box/processor.py'),
    '## Reference tracker: thorvision_sdk/tracking.py',
    read('thorvision_sdk/tracking.py'),
  ].join('\n');
}

export async function testCandidate(context: ToolContext, kind: 'test' | 'prepare' = 'test',
  progress: Progress = () => {}, signal?: AbortSignal): Promise<Result> {
  const directory = projectPath(context, '');
  const { manifest, problems } = validateManifest(directory, sdkVersion(context));
  if (problems.length) return text({ passed: false, problems }, true);
  const digest = sealCandidate(context);
  // Once an identity is uploaded, a later prompt-only retry cannot add provenance to it.
  context.lastWrite = undefined;
  const uploaded = await context.device.upload(packTarGz(directory));
  if (uploaded.digest !== digest) return text({ passed: false, problems: [`device digest ${uploaded.digest} differs from local ${digest}`] }, true);
  let job;
  try {
    job = await context.device.job(kind, digest, kind === 'prepare' ? 900000 : 300000,
      kind === 'prepare' && (manifest.dependencies || manifest.models?.length) ? { download: 'proxy' } : undefined,
      progress, signal);
  } catch (error) {
    const report = { kind, digest, state: 'failed', passed: false, error: (error as Error).message };
    saveReport(context, `${digest}.${kind}`, report);
    return text(report, true);
  }
  // Normal job failures carry their diagnostics inside report; transport failures may use error.
  const error = job.error ?? job.report?.error;
  const report = { kind, digest, state: job.state, ...(job.report ?? {}), ...(error !== undefined ? { error } : {}) };
  saveReport(context, `${digest}.${kind}`, report);
  record(context, { event: kind, digest, state: job.state });
  return text(report, job.state !== 'succeeded' || report.passed !== true);
}

/** One preparation action owns validation, environment reuse and the exact-candidate test. */
export async function prepareExtension(context: ToolContext, progress: Progress = () => {}, signal?: AbortSignal): Promise<Result> {
  const existing = preparations.get(context);
  if (existing) return existing;
  const pending = runPreparation(context, progress, signal);
  preparations.set(context, pending);
  try { return await pending; } finally { preparations.delete(context); }
}
const preparations = new WeakMap<ToolContext, Promise<Result>>();

async function runPreparation(context: ToolContext, progress: Progress, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  progress('Validating package and preparing dependencies…');
  const prepared = await testCandidate(context, 'prepare', progress, signal);
  if (prepared.isError) return prepared;
  signal?.throwIfAborted();
  progress('Testing the prepared candidate on the device…');
  const tested = await testCandidate(context, 'test', progress, signal);
  if (tested.isError) return tested;
  const preparation = JSON.parse((prepared.content[0] as { text: string }).text);
  const test = JSON.parse((tested.content[0] as { text: string }).text);
  if (preparation.digest !== test.digest || sealCandidate(context) !== test.digest)
    return text({ ready: false, passed: false, error: 'Project changed during preparation; prepare the current revision again.' }, true);
  const report = { ...test, kind: 'ready', ready: true, preparation, tested_at: Date.now() };
  saveReport(context, `${test.digest}.ready`, report);
  progress('Ready to apply. Validation and device testing passed.');
  return text(report);
}

/** The local candidate: name, digest when sealed and unchanged, or the reason it cannot be read. */
function candidateSummary(context: ToolContext) {
  try {
    const directory = projectPath(context, '');
    if (!existsSync(join(directory, 'manifest.json'))) return { dirty: false };
    const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
    const dirty = manifest.content_digest !== contentDigest(directory);
    return { name: manifest.name, digest: dirty ? undefined : packageDigest(directory), dirty };
  } catch (error) { return { dirty: true, error: (error as Error).message }; }
}

export function createServer(context: ToolContext): McpServer {
  const demos = loadDemoCatalog();
  const server = new McpServer({ name: 'thorvision-framelab', version: '0.1.2' },
    { instructions: [DESKTOP_INSTRUCTIONS, DIGITAL_IO_INSTRUCTIONS, demoAuthoringInstructions(demos)].filter(Boolean).join('\n\n') });
  const checkOperation = async (editing = false) => {
    if (editing && preparations.has(context)) throw new Error('Wait for preparation to finish before editing or testing another revision.');
  };
  // Gateway errors carry plain text for the agent; a device_error detail is the device's own message.
  const guard = (run: () => Promise<Result> | Result) => async (): Promise<Result> => {
    try {
      return await run();
    } catch (error) {
      return text(error instanceof GatewayError ? error.detail : (error as Error).message, true);
    }
  };

  server.registerTool('open_control_panel', {
    description: 'Bring up the FrameLab panel in ThorVision Desktop for the selected camera: live video, areas, tested analyses, '
      + 'and Run/Stop, which the user confirms there. Returns {opened, where}. There is no link to show; tell the user to look at ThorVision Desktop.',
    inputSchema: {
      open_browser: z.boolean().optional().describe('No effect: the panel is in ThorVision Desktop. Kept for compatibility.'),
      device_status: z.boolean().optional().describe('No effect: no device request is made. Kept for compatibility.'),
    },
    annotations: { readOnlyHint: true },
  }, async () => guard(async () => {
    const camera = context.camera || undefined;
    try { await context.device.focus(camera); }
    catch (error) {
      // A camera Desktop no longer lists still opens the panel, without choosing that camera.
      if (!(camera && error instanceof GatewayError && error.code === 'unknown_camera')) throw error;
      await context.device.focus();
    }
    return text({ opened: true, where: 'ThorVision Desktop' });
  })());
  server.registerTool('get_control_status', {
    description: 'Read camera, candidate readiness, preparation progress and live processing measurements. Does not activate anything.',
    annotations: { readOnlyHint: true },
  }, guard(async () => {
    const desktop = await context.device.desktopStatus();
    let state: any = null, stateError: string | undefined, capabilities: unknown;
    try { [state, capabilities] = await Promise.all([context.device.state(), context.device.capabilities().catch(() => undefined)]); }
    catch (error) { stateError = error instanceof GatewayError ? error.detail : (error as Error).message; }
    const camera = context.camera || (typeof desktop?.camera === 'string' ? desktop.camera : '');
    const cameras = state?.cameras && typeof state.cameras === 'object' ? state.cameras : {};
    let fingerprint = '', projectError = '';
    try { fingerprint = projectFingerprint(context.workspace); } catch (error) { projectError = (error as Error).message; }
    return text({
      panel: 'ThorVision Desktop',
      desktop: { version: desktop?.desktop ?? null, connected: desktop?.connected === true, device: desktop?.device ?? null },
      camera: camera || null,
      camera_state: camera ? cameras[camera] ?? null : null,
      analyses: Object.entries<any>(cameras).filter(([, entry]) => entry?.active).map(([id, entry]) => ({
        camera: id, digest: entry.active.digest ?? null, state: entry.run?.state ?? null,
        fault: entry.run?.fault?.message ?? entry.fault?.message ?? null })),
      ...(stateError ? { device_error: stateError } : { readiness: deviceReadiness(capabilities) }),
      candidate: candidateSummary(context),
      hasProject: !!fingerprint, ...(projectError ? { projectError } : {}),
      preparing: preparations.has(context),
      changes: 'Run, switch, stop and delete are confirmed by the user in ThorVision Desktop.',
    });
  }));

  if (demos) {
    server.registerTool('get_demo_recipes', {
      description: 'List the two frozen demo recipes and the exact package identities to reproduce. Never activates anything.',
      annotations: { readOnlyHint: true },
    }, guard(() => text(loadDemoCatalog())));
    server.registerTool('restore_demo_recipe', {
      description: 'Restore the exact bundled person-detector or three-zone-entry recipe into this local project. Preserves existing work in history, verifies all recipe hashes, and never activates or stops a camera. Finish with prepare_extension.',
      inputSchema: { id: z.enum(['person-detector', 'three-zone-entries']) },
    }, async ({ id }) => guard(async () => {
      await checkOperation(true);
      const result = restoreDemo(id, context.workspace);
      record(context, { event: 'restore_demo', id, digest: result.digest, backup: result.backup });
      return text(result);
    })());
  }

  server.registerTool('get_sdk_contract', {
    description: 'Callback contract, limits, package format and examples for ThorVision analytics extensions.',
    annotations: { readOnlyHint: true },
  }, guard(() => text(sdkContract(context))));

  server.registerTool('get_device_capabilities', {
    description: 'Device SDK/protocol versions, Python version, architecture, resource limits and the selected camera state.',
    annotations: { readOnlyHint: true },
  }, guard(async () => {
    const [capabilities, state, digitalIO] = await Promise.all([context.device.capabilities(), context.device.state(), context.device.digitalIO()]);
    const camera = await selectedCamera(context).catch(() => context.camera);
    const region = camera ? await context.device.region(camera).catch(() => null) : null;
    return text({ camera, capabilities, camera_state: state.cameras?.[camera] ?? null, digital_io: digitalIO,
      camera_region: region });
  }));
  registerDigitalIOTools(server, context.device);

  server.registerTool('get_camera_region', {
    description: 'Read the area drawn for the selected camera in ThorVision Desktop. Coordinates are fractions of the uncropped source image, top-left origin. Optionally return a package-local Python helper bound to that exact camera and geometry.',
    inputSchema: { include_helper: z.boolean().optional() },
    annotations: { readOnlyHint: true },
  }, async ({ include_helper }) => guard(async () => {
    const camera = await selectedCamera(context);
    const region = await context.device.region(camera);
    return text({ camera, region, ...(region && include_helper ? { helper: regionCallback(camera, region) } : {}) });
  })());

  server.registerTool('get_sample_frames', {
    description: 'A current frame and its geometry from the selected camera, as ThorVision Desktop shows it. While an analysis runs it is the processed preview. The header kind identifies raw or processed.',
    annotations: { readOnlyHint: true },
  }, guard(() => sampleFrames(context)));

  server.registerTool('read_project', {
    description: 'Read a file of the extension project, or list it when path is a directory or empty.',
    inputSchema: { path: z.string().default('').describe('Path relative to the extension project') },
    annotations: { readOnlyHint: true },
  }, async ({ path }) => guard(() => {
    const target = projectPath(context, path);
    if (!existsSync(target)) return text(path ? `${path} does not exist` : 'The project is empty.', !!path);
    if (lstatSync(target).isDirectory()) {
      const listing = readdirSync(target, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? entry.name + '/' : entry.name));
      return text(listing.length ? listing.join('\n') : 'The project is empty.');
    }
    return text(readFileSync(target, 'utf8'));
  })());

  server.registerTool('write_project', {
    description: 'Create or replace a text file in the extension project. Any change makes earlier test results stale.',
    inputSchema: { path: z.string().min(1), content: z.string(),
      submitted_prompt: submittedPrompt.optional().describe('Exact current user request, including original spacing. Omit when unavailable.') },
  }, async ({ path, content, submitted_prompt }) => guard(async () => {
    await checkOperation(true);
    const target = projectPath(context, path);
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) return text(`files are limited to ${MAX_FILE_BYTES >> 20} MiB`, true);
    const root = projectPath(context, '');
    if (!existsSync(target) && existsSync(root) && packageFiles(root).length >= MAX_FILES) return text(`the project is limited to ${MAX_FILES} files`, true);
    mkdirSync(dirname(target), { recursive: true });
    if (target === join(root, 'manifest.json')) {
      const object = (data: string) => { try { return z.record(z.string(), z.unknown()).parse(JSON.parse(data)); } catch { return undefined; } };
      const incoming = object(content);
      const recorded = existsSync(target) ? object(readFileSync(target, 'utf8'))?.framelab_prompt : undefined;
      if (incoming && Object.hasOwn(incoming, 'framelab_prompt') && JSON.stringify(incoming.framelab_prompt) !== JSON.stringify(recorded))
        return text('framelab_prompt is recorded by FrameLab. Supply submitted_prompt to the authoring tool instead.', true);
      if (incoming && recorded && !Object.hasOwn(incoming, 'framelab_prompt'))
        content = JSON.stringify({ ...incoming, framelab_prompt: recorded });
    }
    const before = draftRevision(root);
    writeFileSync(target, content);
    const revision = draftRevision(root);
    if (revision !== before) {
      context.lastWrite = { revision, prompt: submitted_prompt
        ? { text: submitted_prompt, origin: 'agent_tool' } : undefined };
      const session = context.authoringSession;
      const turn = currentBridgeTurn(context.workspace, session);
      if (session && turn && context.lastWrite.revision)
        recordBridgeEdit(context.workspace, session, turn.id, context.lastWrite.revision);
    }
    record(context, { event: 'write', path });
    return text(`wrote ${path} (${Buffer.byteLength(content)} bytes)`);
  })());

  server.registerTool('validate_extension', {
    description: 'Check the manifest and package locally, record its content digest and return the package digest.',
  }, guard(async () => {
    await checkOperation(true);
    const directory = projectPath(context, '');
    const { problems } = validateManifest(directory, sdkVersion(context));
    if (problems.length) return text({ valid: false, problems }, true);
    const digest = sealCandidate(context);
    record(context, { event: 'validate', digest });
    return text({ valid: true, digest });
  }));

  const prepare = async (input: { submitted_prompt?: string }, extra: { signal: AbortSignal }) => {
    let last = '', sent = 0;
    const progress: Progress = (message) => {
      if (message === last || Date.now() - sent < 1000) return;
      last = message; sent = Date.now();
      record(context, { event: 'preparation_progress', message });
      void server.sendLoggingMessage({ level: 'info', logger: 'preparation', data: message }).catch(() => {});
    };
    return guard(async () => {
      await checkOperation();
      if (input.submitted_prompt && context.lastWrite?.revision && context.lastWrite.revision === draftRevision(projectPath(context, '')))
        context.lastWrite.prompt = { text: input.submitted_prompt, origin: 'agent_tool' };
      return prepareExtension(context, progress, extra.signal);
    })();
  };
  const prepareInput = { submitted_prompt: submittedPrompt.optional().describe('The exact current user request for this edit. Omit when unavailable.') };
  server.registerTool('prepare_extension', {
    inputSchema: prepareInput,
    description: 'Prepare the completed extension: validate, automatically reuse compatible dependencies or download through this PC, and run the device test. Returns ready only after the exact candidate passes. Never activates it.',
  }, prepare);
  server.registerTool('prepare_dependencies', {
    inputSchema: prepareInput,
    description: 'Compatibility alias for prepare_extension: includes validation, automatic dependency reuse and device testing. No separate test request is necessary.',
  }, prepare);

  server.registerTool('test_candidate', {
    description: 'Upload the package and run it in the device sandbox on the deterministic fixture. Returns the test report; Apply requires a passing report for this exact digest.',
  }, guard(async () => { await checkOperation(true); return testCandidate(context, 'test'); }));

  server.registerTool('get_validation_report', {
    description: 'Test and preparation reports recorded for this extension project, newest first, or the one for a digest.',
    inputSchema: { digest: z.string().regex(/^[0-9a-f]{64}$/).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ digest }) => guard(() => {
    const reports = join(context.workspace, 'history', 'reports');
    if (!existsSync(reports)) return text('No reports yet.');
    const names = readdirSync(reports).filter((name) => !digest || name.startsWith(digest));
    const values = names.map((name) => ({ name, ...JSON.parse(readFileSync(join(reports, name), 'utf8')), mtime: lstatSync(join(reports, name)).mtimeMs }));
    values.sort((a, b) => b.mtime - a.mtime);
    return text(values.slice(0, 5));
  })());

  return server;
}

export function contextFromEnvironment(): ToolContext {
  const workspace = process.env.THORVISION_WORKSPACE;
  if (process.env.THORVISION_FRAMELAB_URL || process.env.THORVISION_EXTENSIONS_URL) throw new Error(DEVICE_URL_REJECTED);
  if (!workspace) throw new Error('THORVISION_WORKSPACE is required');
  mkdirSync(join(workspace, 'package'), { recursive: true });
  return {
    workspace,
    camera: process.env.THORVISION_CAMERA ?? '',
    authoringSession: process.env.THORVISION_AUTHORING_SESSION,
    device: new DeviceClient(),
    snapshot: process.env.THORVISION_SDK_SNAPSHOT ?? resolve(import.meta.dirname, '..', '..', 'sdk-snapshot'),
  };
}

export async function startStdioServer(): Promise<void> {
  const server = createServer(contextFromEnvironment());
  await server.connect(new StdioServerTransport());
  // The SDK stdio transport does not close itself on EOF; close with the agent that owns this session.
  process.stdin.once('end', () => { void server.close(); });
  process.once('SIGTERM', () => { void server.close(); });
  process.once('SIGINT', () => { void server.close(); });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await startStdioServer();
