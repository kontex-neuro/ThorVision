// Human-facing loopback UI. The model's MCP surface never executes activation or cleanup.
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { ControlSession, type ControlAction } from './control.js';
import { sourcePromptOf, submittedPrompt } from './package.js';
import { DeviceClient } from './device.js';
import { deviceReadiness } from './device-readiness.js';
import { loadDemoCatalog } from './demos.js';
import { recoverySnapshot, type PreviewRecovery } from './recovery.js';
import { CaptureSourceControl, FALLBACK_FORMAT_LABEL, type CaptureSource } from './capture-source.js';

import { previewDefaults } from './camera-preview.js';
import { CameraGroup, GROUP_HOLDER, frameEnvelope } from './camera-group.js';
import { NativeThumbnails } from './native-thumbnail.js';
import { hubDefaults, PreviewHub } from './preview-hub.js';
import { CameraCatalog, PanelViewers, panelFramesRequest, panelReleaseRequest, panelSlotsRequest } from './panel-viewers.js';
import { PromptTemplateStore, templateCreate, templateUpdate, templateDelete } from './prompt-templates.js';
import { PanelStateStore, type PanelSlots } from './panel-state.js';
import { z } from 'zod';
import { regionRequest, sameAspect } from './camera-region.js';

const SINGLE_HOLDER = 'legacy:single';
/** The legacy grid route serves at most this many distinct live previews at a time. */
const GROUP_FRAME_LIMIT = 2;
const choiceId = z.string().regex(/^[a-f0-9]{64}$/);
const panelSelectRequest = z.object({ camera: z.string().min(1).max(1024), choice: choiceId.optional() });
const panelFormatRequest = z.object({ camera: z.string().min(1).max(1024), choice: choiceId, previous: choiceId.optional() });
const savedProfile = z.object({
  digest: choiceId,
  ready: z.boolean().optional(),
  manifest: z.object({ name: z.string().optional(), version: z.string().optional(), description: z.string().optional() }).passthrough().nullish(),
  report: z.object({ time: z.number().optional(), frames: z.number().optional(), camera: z.string().optional(),
    state: z.string().optional(), error: z.string().nullish() }).nullish(),
});
const tileAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('apply'), camera: panelSelectRequest.shape.camera, digest: choiceId }),
  z.object({ action: z.literal('stop'), camera: panelSelectRequest.shape.camera }),
]);
class RequestError extends Error { constructor(readonly status: number, message: string) { super(message); } }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestError(400, result.error.issues.map(issue => issue.message).join('; '));
  return result.data;
}

type PrepareResult = { content: { type: string; text?: string }[]; isError?: boolean };
export interface WorkbenchOptions {
  device: DeviceClient;
  baseUrl: string;
  workspace: string;
  camera: string;
  selectCamera: (camera: string) => void;
  authoringPrompt?: (text: string | undefined) => void;
  fingerprint: () => string;
  candidateIsCurrent?: (fingerprint: string) => boolean;
  candidate: () => { name?: string; digest?: string; dirty: boolean; error?: string };
  isPreparing?: () => boolean;
  prepare: (progress: (message: string) => void, signal: AbortSignal) => Promise<PrepareResult>;
  finalize: (startedAt: number, progress: (message: string) => void, signal: AbortSignal) => Promise<void>;
  previewTiming?: Partial<typeof previewDefaults>;
  /** Test injection: hold/lease lifetime, catalog cache age and clock for preview interests. */
  panelTiming?: { holdMs?: number; catalogMaxAgeMs?: number; now?: () => number };
}

// The page's own files, by exact request path: [file under control-ui, content type].
const STATIC_FILES: Record<string, [string, string]> = {
  '/': ['cameras.html', 'text/html'],
  '/single': ['index.html', 'text/html'],
  '/prompt-binding.js': ['../plugins/thorvision-framelab/hooks/prompt-binding.js', 'text/javascript'],
  '/starters.js': ['starters.js', 'text/javascript'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/cameras': ['cameras.html', 'text/html'],
  '/prompt-templates.js': ['prompt-templates.js', 'text/javascript'],
  '/regions.js': ['regions.js', 'text/javascript'],
  '/cameras.js': ['cameras.js', 'text/javascript'],
  '/fonts/Inter.ttf': ['fonts/Inter.ttf', 'font/ttf'],
  '/fonts/DDIN-Bold.otf': ['fonts/DDIN-Bold.otf', 'font/otf'],
};

export class ControlWorkbench {
  readonly control: ControlSession;
  private readonly token = randomBytes(32).toString('hex');
  private readonly server = createServer((request, response) => { void this.handle(request, response); });
  private port = 0;
  private busy?: AbortController;
  private mutating = false;
  private reserving = false;
  private authoring?: { fingerprint: string; startedAt: number };
  private readonly initialFingerprint: string;
  private candidateClaimed = false;
  private operation = { state: 'idle', message: 'Describe your processing idea in your agent.', updatedAt: Date.now() };
  private readonly previews: PreviewHub;
  private readonly thumbnails = new NativeThumbnails();
  private readonly viewers: PanelViewers;
  private readonly catalog: CameraCatalog;
  private readonly panelState: PanelStateStore;
  private readonly promptTemplates: PromptTemplateStore;
  private readonly holdMs: number;
  private readonly now: () => number;
  private panelAttempts = new Map<string, { startedAt: number; error?: string }>();
  /** Legacy grid demand: at most GROUP_FRAME_LIMIT distinct cameras, each until its last request + holdMs. */
  private readonly groupDemand = new Map<string, number>();
  private readonly group: CameraGroup;
  private readonly capture: CaptureSourceControl;
  private captureAttempt?: { camera: string; startedAt: number; error?: string };
  private staticRoot = resolve(import.meta.dirname, '..', 'control-ui');

  constructor(private readonly options: WorkbenchOptions) {
    this.capture = new CaptureSourceControl(options.device);
    try { this.initialFingerprint = options.fingerprint(); } catch { this.initialFingerprint = ''; }
    this.control = new ControlSession(options.device, { camera: options.camera, workspace: options.workspace });
    this.now = options.panelTiming?.now ?? Date.now;
    this.holdMs = options.panelTiming?.holdMs ?? hubDefaults.holdMs;
    if (!(this.holdMs > 0 && this.holdMs <= hubDefaults.holdMs)) throw new Error('Preview holds must last 1 ms to 15 s.');
    this.previews = new PreviewHub(options.baseUrl, options.previewTiming, { now: this.now });
    this.viewers = new PanelViewers(this.previews, this.holdMs, this.now);
    this.catalog = new CameraCatalog(() => options.device.cameras(), options.panelTiming?.catalogMaxAgeMs ?? 3000, this.now);
    this.promptTemplates = new PromptTemplateStore(options.workspace);
    this.panelState = new PanelStateStore(options.workspace, options.device.url);
    this.group = new CameraGroup(this.control, this.capture, this.previews);
  }

  /**
   * Listens on loopback at a random IANA private port (49152..65535). Never port 0: Windows may assign ephemeral
   * ports that Fetch blocks ("bad port"). Collisions and Windows excluded ranges (EADDRINUSE/EACCES) retry with a
   * fresh random port, bounded; any other error, or exhausting attempts, rejects with the last error.
   */
  async start(): Promise<{ url: string; api: string; token: string }> {
    const attempts = 32;
    for (let attempt = 1; ; attempt++) {
      const port = randomInt(49152, 65536);
      try {
        await new Promise<void>((resolvePromise, reject) => {
          const onError = (error: Error) => { this.server.off('listening', onListening); reject(error); };
          const onListening = () => { this.server.off('error', onError); resolvePromise(); };
          this.server.once('error', onError);
          this.server.once('listening', onListening);
          this.server.listen(port, '127.0.0.1');
        });
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code !== 'EADDRINUSE' && code !== 'EACCES') || attempt >= attempts) {
          throw new Error(`Control workbench could not listen on 127.0.0.1 (attempt ${attempt}, port ${port}): ${(error as Error).message}`, { cause: error });
        }
      }
    }
    this.port = (this.server.address() as { port: number }).port;
    return this.connection();
  }

  connection() {
    return { url: `http://localhost:${this.port}/#${this.token}`, api: `http://127.0.0.1:${this.port}`, token: this.token };
  }

  get changingDevice(): boolean { return this.mutating || this.reserving; }

  /** Test/diagnostic view of shared preview resources. */
  get previewResources() { return this.previews; }
  get panelStateFile() { return this.panelState.path; }
  flushPanelState() { return this.panelState.flush(); }

  async close() {
    this.group.close();
    this.busy?.abort();
    this.viewers.close();
    this.previews.close();
    this.thumbnails.close();
    this.panelAttempts.clear();
    this.groupDemand.clear();
    this.server.closeAllConnections();
    await new Promise<void>((done) => this.server.close(() => done()));
  }

  private update(state: string, message: string) { this.operation = { state, message, updatedAt: Date.now() }; }

  private startPreparation(finalizeAt?: number) {
    if (this.busy) return;
    if (this.changingDevice || this.options.isPreparing?.()) throw new Error('Another device operation is in progress.');
    if (this.authoring && finalizeAt === undefined) throw new Error('Wait for Claude to finish editing before preparing.');
    this.candidateClaimed = true;
    const abort = new AbortController();
    this.busy = abort;
    this.update('preparing', 'Checking this revision, dependencies and device tests…');
    const progress = (message: string) => this.update('preparing', message);
    void (async () => {
      try {
        if (finalizeAt !== undefined) await this.options.finalize(finalizeAt, progress, abort.signal);
        else {
          const result = await this.options.prepare(progress, abort.signal);
          if (result.isError) throw new Error(result.content.map((item) => item.text ?? '').join('\n'));
        }
        abort.signal.throwIfAborted();
        this.update('ready', 'Device tests passed. Review the candidate, then run it on your camera.');
      } catch (error) {
        this.update(abort.signal.aborted ? 'cancelled' : 'failed', (error as Error).message);
      } finally { if (this.busy === abort) this.busy = undefined; }
    })();
  }

  async status() {
    let revision = this.control.cameraRevision;
    let snapshot = await this.control.snapshot();
    while (revision !== this.control.cameraRevision) {
      revision = this.control.cameraRevision;
      snapshot = await this.control.snapshot();
    }
    this.noteCatalog(snapshot);
    const detected = snapshot.cameras.filter((camera) => camera.discovered);
    if (!detected.some((camera) => camera.id === snapshot.camera) && detected.length === 1) {
      this.control.selectDiscovered(detected[0].id, snapshot.cameras, revision);
      snapshot.camera = this.control.camera;
    }
    const camera = snapshot.camera ?? '';
    if (this.captureAttempt && this.captureAttempt.camera !== camera) this.captureAttempt = undefined;
    if (camera !== this.options.camera) { this.options.camera = camera; this.options.selectCamera(camera); }
    // Read-only: the preview is opened and renewed only by frame requests.
    const shared = this.previews.peek(camera);
    const frame = shared?.freshFrame();
    const previewState = shared?.previewState ?? 'idle';
    const preview: PreviewRecovery = { state: frame ? 'live' : previewState === 'live' ? 'reconnecting' : previewState,
      kind: frame?.header.kind ?? null, last_frame_at: shared?.lastFrameAt ?? null, retry_at: shared?.retryAt ?? null };
    let capture: CaptureSource = await this.capture.status(camera);
    const attempt = this.captureAttempt?.camera === camera ? this.captureAttempt : undefined;
    if (frame) capture = { ...capture, state: 'live', message: capture.choices.length ? 'Live camera preview.' : capture.message };
    else if (attempt) capture = { ...capture, state: attempt.error || Date.now() - attempt.startedAt > 15000 ? 'fault' : 'waiting',
      message: attempt.error || (Date.now() - attempt.startedAt > 15000
        ? 'Camera capture was requested, but no preview frame arrived. Check the camera source and device capture logs.'
        : 'Preview waiting for camera capture. No frame has arrived yet.') };
    let fingerprint = '', projectError = '';
    try { fingerprint = this.options.fingerprint(); } catch (error) { projectError = (error as Error).message; }
    return { ...snapshot, multiCameraExperiment: true, demo: loadDemoCatalog(), capabilities: { sdk: snapshot.capabilities?.sdk },
      readiness: deviceReadiness(snapshot.capabilities),
      candidate: { ...this.options.candidate(), currentSession: this.candidateClaimed || !!this.options.candidateIsCurrent?.(fingerprint)
        || !!fingerprint && fingerprint !== this.initialFingerprint },
      operation: this.operation, busy: !!this.busy || this.changingDevice || !!this.options.isPreparing?.(),
      canCancel: !!this.busy, authoring: !!this.authoring,
      hasProject: !!fingerprint, projectError, preview: frame ? { ...frame.header, receivedAt: frame.receivedAt } : null,
      recovery: recoverySnapshot(snapshot, preview), capture };
  }

  private noteCatalog(snapshot: { cameras: { id: string; discovered: boolean }[]; cameraDiscoveryError?: string }) {
    if (!snapshot.cameraDiscoveryError) this.catalog.note(snapshot.cameras.filter(c => c.discovered).map(c => c.id));
  }

  /** Legacy single-camera frame: a time-limited interest in the selected camera only. */
  private async singleFrame() {
    const revision = this.control.cameraRevision, camera = this.control.camera ?? '';
    const known = camera ? await this.catalog.known() : undefined;
    // A request that raced a camera change must neither keep nor open the old camera.
    if (revision !== this.control.cameraRevision) return undefined;
    if (!camera || !known?.has(camera)) { this.previews.release(SINGLE_HOLDER); return undefined; }
    this.previews.releaseExcept(SINGLE_HOLDER, new Set([camera]));
    this.previews.acquire(SINGLE_HOLDER, camera, this.holdMs);
    return this.previews.frame(camera);
  }

  /** Legacy grid frame: a time-limited interest in one discovered camera. The shared legacy holder
   * keeps at most two distinct previews; while both are still demanded, other cameras get no frame
   * (and open nothing) instead of retiring them. A slot frees once its camera goes idle for holdMs.
   * Never starts physical capture. */
  private async groupFrame(camera: string) {
    const known = camera ? await this.catalog.known() : undefined;
    const now = this.now();
    for (const [id, until] of [...this.groupDemand])
      if (until <= now || (known && !known.has(id))) { this.groupDemand.delete(id); this.previews.release(GROUP_HOLDER, id); }
    if (!camera || !known?.has(camera)) {
      if (camera) { this.groupDemand.delete(camera); this.previews.release(GROUP_HOLDER, camera); }
      return null;
    }
    if (!this.groupDemand.has(camera) && this.groupDemand.size >= GROUP_FRAME_LIMIT) return null;
    this.groupDemand.set(camera, now + this.holdMs);
    this.previews.acquire(GROUP_HOLDER, camera, this.holdMs);
    return this.group.frame(camera) ?? null;
  }

  /** Physical device status is the authority: a confirmed active source (or a fresh frame) completes
   * an attempt, so a running source never turns into a fault just because time passed. A fault is
   * reported only for an attempt that failed or that the device never confirmed. */
  private attemptState(camera: string, capture: CaptureSource): CaptureSource {
    if (this.previews.frame(camera)) { this.panelAttempts.delete(camera); return { ...capture, state: 'live' }; }
    if (capture.state === 'active') { this.panelAttempts.delete(camera); return capture; }
    const attempt = this.panelAttempts.get(camera);
    if (!attempt) return capture;
    const late = this.now() - attempt.startedAt > 15000;
    return { ...capture, state: attempt.error || late ? 'fault' : 'waiting',
      message: attempt.error || (late ? 'Camera capture was requested, but no preview frame arrived. Check the camera source and device capture logs.'
        : 'Preview waiting for camera capture. No frame has arrived yet.') };
  }

  /** Read-only panel catalog: never opens capture, starts previews or renews interests. */
  async panelStatus() {
    const busy = !!this.busy || this.changingDevice || !!this.authoring || !!this.options.isPreparing?.();
    let rows: Awaited<ReturnType<CaptureSourceControl['statusAll']>>;
    let capabilities: unknown;
    try {
      [rows, capabilities] = await Promise.all([
        this.capture.statusAll(), this.options.device.capabilities().catch(() => undefined),
      ]);
    }
    catch (error) {
      return { cameras: [], slots: [null, null] as PanelSlots, busy, operation: this.operation,
        discoveryError: error instanceof Error ? error.message : String(error) };
    }
    this.catalog.note(rows.map(row => row.id));
    for (const camera of [...this.panelAttempts.keys()]) if (!rows.some(row => row.id === camera)) this.panelAttempts.delete(camera);
    const cameras = rows.map(({ id, name, capture }) => {
      const saved = this.panelState.format(id);
      const savedChoice = saved && capture.choices.some(choice => choice.id === saved) ? { savedChoice: saved } : {};
      const region = this.panelState.region(id);
      const frame = this.previews.frame(id)?.header;
      const active = capture.current;
      const regionNeedsReview = !!region && (
        !!active?.width && !!active.height && !sameAspect(region.source, [active.width, active.height]) ||
        !!frame && !sameAspect(region.source, frame.source ?? [frame.width, frame.height]));
      return { id, name, region, regionNeedsReview,
        capture: { ...this.attemptState(id, capture), ...savedChoice } };
    });
    // Slots show cameras that exist and are running (or whose explicit start is pending).
    const usable = (id: string | null) => {
      const camera = id === null ? undefined : cameras.find(c => c.id === id);
      return !!camera && ['active', 'live', 'waiting'].includes(camera.capture.state);
    };
    const remembered = this.panelState.slots;
    let slots: PanelSlots;
    if (remembered) slots = remembered.map(id => usable(id) ? id : null) as PanelSlots;
    else {
      const running = cameras.filter(c => usable(c.id)).map(c => c.id);
      slots = [running[0] ?? null, running[1] ?? null];
    }
    const analysisCamera = cameras.find(camera => camera.id === this.control.camera)?.id ?? null;
    return { cameras, slots, analysisCamera, busy, operation: this.operation, readiness: deviceReadiness(capabilities) };
  }

  private async analysisProfiles() {
    const snapshot = await this.control.snapshot();
    const candidate = this.options.candidate();
    const rows = snapshot.packages.flatMap(value => {
      const item = savedProfile.safeParse(value);
      return item.success ? [item.data] : [];
    }).sort((a, b) => (a.report?.time ?? 0) - (b.report?.time ?? 0) || a.digest.localeCompare(b.digest));
    const numbers = await this.panelState.profileNumbers(rows.map(row => row.digest));
    const profiles = rows.map(row => ({
      digest: row.digest, number: numbers.get(row.digest)!, name: row.manifest?.name ?? 'Analysis',
      version: row.manifest?.version, description: row.manifest?.description, sourcePrompt: sourcePromptOf(row.manifest),
      ready: row.ready === true, report: row.report, editable: !candidate.dirty && candidate.digest === row.digest,
    })).sort((a, b) => a.number - b.number);
    return { profiles, candidate, cameras: snapshot.cameras.map(camera => ({
      id: camera.id, name: camera.name, discovered: camera.discovered, digest: camera.state?.active?.digest,
      state: camera.state?.run?.state, fault: camera.state?.run?.fault?.message ?? camera.state?.fault?.message,
    })), busy: this.changingDevice || !!this.busy || !!this.authoring || !!this.options.isPreparing?.(),
    operation: this.operation, limit: snapshot.capabilities?.limits?.max_active_cameras };
  }

  private async panelFrames(body: unknown) {
    const request = parse(panelFramesRequest, body);
    // Prototype-free: stable ids are arbitrary device strings (for example "__proto__").
    const frames: Record<string, ReturnType<CameraGroup['frame']> | null> = Object.create(null);
    for (const id of request.slots) if (id !== null) frames[id] = null;
    if (!this.viewers.begin(request.viewer, request.seq)) return { frames, stale: true };
    const known = await this.catalog.known();
    if (!this.viewers.current(request.viewer, request.seq)) return { frames, stale: true };
    // While discovery is failing with no recent catalog, release this viewer's holds and serve nothing.
    const served = this.viewers.apply(request, known ?? new Set());
    await Promise.all([...served].map(async id => {
      const frame = this.previews.frame(id);
      if (!frame) return;
      if (request.nativeThumbnail) {
        const image = await this.thumbnails.image(frame);
        const latest = this.previews.frame(id);
        if (!image || !latest || frame.header.frame.epoch !== latest.header.frame.epoch ||
          performance.now() - frame.observedAt >= (this.options.previewTiming?.freshMs ?? previewDefaults.freshMs)) return;
        frames[id] = frameEnvelope(frame, image);
      } else {
        frames[id] = frameEnvelope(frame);
      }
      // The first delivered frame completes a pending start attempt.
      if (frames[id]) this.panelAttempts.delete(id);
    }));
    if (!this.viewers.current(request.viewer, request.seq)) {
      for (const id of served) frames[id] = null;
      return { frames, stale: true };
    }
    return known ? { frames } : { frames, discoveryError: 'Camera discovery is unavailable. Retry shortly.' };
  }

  private guardSourceMutation() {
    if (this.busy || this.changingDevice || this.options.isPreparing?.() || this.authoring)
      throw new Error('Wait for editing and device operations to finish.');
  }

  /** Explicit panel selection: attach to an active stream, or start an idle supported AIO source.
   * Never retargets the agent's selected camera and never stops capture. Attaching to an already
   * running source is read-only and allowed during editing or device work; starting an idle source
   * keeps the mutation guard and rechecks the device status inside it. */
  private async panelSelect(body: unknown) {
    const request = parse(panelSelectRequest, body);
    const observed = await this.capture.status(request.camera, true);
    if (observed.state === 'active') { this.panelAttempts.delete(request.camera); return; }
    this.guardSourceMutation();
    this.mutating = true;
    try {
      // Authoritative recheck: the source may have started (or vanished) while we waited.
      const capture = await this.capture.status(request.camera, true);
      if (capture.state === 'active') { this.panelAttempts.delete(request.camera); return; }
      if (capture.state !== 'available') throw new Error(capture.message);
      let choice: CaptureSource['choices'][number] | undefined;
      if (request.choice) {
        choice = capture.choices.find(c => c.id === request.choice);
        if (!choice) throw new Error('This camera format changed. Choose a currently reported format.');
      } else {
        const saved = this.panelState.format(request.camera);
        choice = capture.choices.find(c => c.id === saved) ?? capture.choices.find(c => c.label === FALLBACK_FORMAT_LABEL)
          ?? capture.choices[0];
      }
      if (!choice) throw new Error('No supported camera capture format was reported.');
      const attempt: { startedAt: number; error?: string } = { startedAt: this.now() };
      this.panelAttempts.set(request.camera, attempt);
      try { await this.capture.start({ camera: request.camera, choice: choice.id }, request.camera, 'start'); }
      catch (error) { attempt.error = error instanceof Error ? error.message : String(error); throw error; }
      await this.panelState.setFormat(request.camera, choice.id);
    } finally { this.mutating = false; }
  }

  /** Format change: restart an active, non-recording source at its fresh revision, or remember an idle choice. */
  private async panelFormat(body: unknown) {
    const request = parse(panelFormatRequest, body);
    this.guardSourceMutation();
    this.mutating = true;
    try {
      const capture = await this.capture.status(request.camera, true);
      if (capture.state === 'available') {
        if (request.previous !== undefined) throw new Error('The capture format changed. Select the format again.');
        if (!capture.choices.some(c => c.id === request.choice)) throw new Error('This camera format changed. Choose a currently reported format.');
      } else if (capture.state === 'active') {
        if (!capture.current || request.previous !== capture.current.revision) throw new Error('The capture format changed. Select the format again.');
        if (capture.recording !== false) throw new Error('Camera capture is managed by the recorder.');
        if (!capture.choices.some(c => c.id === request.choice)) throw new Error(capture.choices.length
          ? 'This camera format changed. Choose a currently reported format.' : capture.message);
        await this.capture.start({ camera: request.camera, choice: request.choice, previous: request.previous }, request.camera, 'restart');
        this.panelAttempts.set(request.camera, { startedAt: this.now() });
        this.previews.reset(request.camera);
      } else throw new Error(capture.message);
      await this.panelState.setFormat(request.camera, request.choice);
    } finally { this.mutating = false; }
  }

  private json(response: ServerResponse, status: number, value: unknown) {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  }

  private async body(request: IncomingMessage, maxBytes = 65536) {
    if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('JSON is required');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBytes) throw new RequestError(413, 'Request exceeds ' + maxBytes / 1024 + ' KiB');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString() || '{}');
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    // Agent hosts on this machine (a local app page or an IDE webview) may embed the panel beside
    // their chat; remote sites may not. Controls still need the token and a same-origin request.
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'self' http://localhost:* http://127.0.0.1:* http://[::1]:* vscode-webview:; base-uri 'none'");
    try {
      const hosts = [`127.0.0.1:${this.port}`, `localhost:${this.port}`];
      if (!hosts.includes(request.headers.host ?? '')) return this.json(response, 403, { error: 'Invalid local host' });
      if (request.headers.origin && !hosts.map((host) => 'http://' + host).includes(request.headers.origin))
        return this.json(response, 403, { error: 'Foreign origin refused' });
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      // A fixed list of page files; no directory or path is passed through.
      const file = request.method === 'GET' ? STATIC_FILES[path] : undefined;
      if (file) {
        response.setHeader('Content-Type', file[1]);
        response.end(readFileSync(resolve(this.staticRoot, file[0])));
        return;
      }
      if (request.headers.authorization !== `Bearer ${this.token}`) return this.json(response, 401, { error: 'Open the live view from the ThorVision panel again.' });
      if (request.method === 'GET' && path === '/api/group/status') return this.json(response, 200, { ...await this.group.status()
        .then(group => { if (!group.discoveryError) this.catalog.note(group.cameras.map(c => c.id)); return group; }),
        busy: this.changingDevice || !!this.busy || !!this.authoring || !!this.options.isPreparing?.(), operation: this.operation });
      if (request.method === 'GET' && path === '/api/group/frame') {
        const camera = new URL(request.url!, 'http://localhost').searchParams.get('camera') ?? '';
        return this.json(response, 200, { frame: await this.groupFrame(camera) });
      }
      // Catalog only: no device, camera or preview involved. Digests and recipe IDs stay server-side.
      if (request.method === 'GET' && path === '/api/demo') {
        const catalog = loadDemoCatalog();
        return this.json(response, 200, { demo: catalog ? { options: catalog.options.map(({ label, prompt }) => ({ label, prompt })) } : null });
      }
      if (request.method === 'GET' && path === '/api/panel/status') return this.json(response, 200, await this.panelStatus());
      if (request.method === 'GET' && path === '/api/prompt-templates') return this.json(response, 200, { templates: await this.promptTemplates.list() });
      if (request.method === 'GET' && path === '/api/profiles') return this.json(response, 200, await this.analysisProfiles());
      if (request.method === 'GET' && path === '/api/status') return this.json(response, 200, await this.status());
      if (request.method === 'GET' && path === '/api/frame') {
        const frame = await this.singleFrame();
        if (!frame) { response.writeHead(204); response.end(); return; }
        response.setHeader('Content-Type', 'image/jpeg');
        response.setHeader('X-Frame-Time', String(frame.receivedAt));
        response.setHeader('X-Frame-Sequence', frame.header.frame.sequence);
        response.setHeader('X-Frame-Camera', encodeURIComponent(frame.header.frame.camera));
        response.setHeader('X-Frame-Kind', frame.header.kind);
        response.end(frame.jpeg);
        return;
      }
      // The native panel's fetch reads text only, so it takes the same frame as base64 JSON.
      if (request.method === 'GET' && path === '/api/frame.json') {
        const frame = await this.singleFrame();
        if (!frame) return this.json(response, 200, { frame: null });
        return this.json(response, 200, { frame: { camera: frame.header.frame.camera,
          jpeg: frame.jpeg.toString('base64'), receivedAt: frame.receivedAt,
          sequence: frame.header.frame.sequence, width: frame.header.width, height: frame.header.height,
          kind: frame.header.kind } });
      }
      if (request.method !== 'POST') return this.json(response, 404, { error: 'Unknown operation' });
      const body = await this.body(request, path === '/api/authoring/begin' ? 1 << 20 : 65536);
      // Viewer interest is never blocked by editing or device work, so release always runs.
      if (path === '/api/panel/release') {
        const { viewer, seq } = parse(panelReleaseRequest, body);
        this.viewers.release(viewer, seq);
        return this.json(response, 200, { ok: true });
      }
      if (path === '/api/panel/frames') return this.json(response, 200, await this.panelFrames(body));
      if (path === '/api/prompt-templates/create') return this.json(response, 201, await this.promptTemplates.create(parse(templateCreate, body)));
      if (path === '/api/prompt-templates/update') return this.json(response, 200, await this.promptTemplates.update(parse(templateUpdate, body)));
      if (path === '/api/prompt-templates/delete') return this.json(response, 200, await this.promptTemplates.remove(parse(templateDelete, body)));
      if (path === '/api/panel/region') {
        const { camera, region } = parse(regionRequest, body);
        if (!(await this.catalog.known())?.has(camera)) throw new RequestError(409, 'This camera is no longer detected.');
        // A running analysis keeps the area it was built with; changing the drawing would no longer show what it measures.
        if ((await this.options.device.state())?.cameras?.[camera]?.active)
          throw new RequestError(409, 'Stop the analysis on this camera before changing its area.');
        const frame = this.previews.frame(camera)?.header;
        if (region) {
          const capture = await this.capture.status(camera, true);
          if (capture.state === 'fault') throw new RequestError(409, 'Camera discovery failed. Retry when the camera is available.');
          const format = capture.current;
          if ((format?.width && format.height && !sameAspect(region.source, [format.width, format.height])) ||
              (frame && !sameAspect(region.source, frame.source ?? [frame.width, frame.height])))
            throw new RequestError(409, 'The source format changed. Reopen the editor on the current preview.');
        }
        await this.panelState.setRegion(camera, region);
        return this.json(response, 200, { camera, region });
      }
      if (path === '/api/panel/slots') {
        const { slots } = parse(panelSlotsRequest, body);
        await this.panelState.setSlots(slots);
        return this.json(response, 200, { ok: true });
      }
      if (path === '/api/authoring/begin') {
        if (this.busy || this.changingDevice || this.options.isPreparing?.())
          throw new Error('A device operation is in progress. Wait for it to finish.');
        // Only this session's mod begins turns, so an open window means the last turn never finished.
        // Keep its baseline so the next finish still prepares edits made by the lost turn.
        if (this.authoring) {
          this.options.authoringPrompt?.(undefined);
          return this.json(response, 200, { ok: true, resumed: true });
        }
        this.reserving = true;
        try {
          await this.status();
          if (!this.control.camera) throw new Error('Select a camera in /framelab first.');
          this.authoring = { fingerprint: this.options.fingerprint(), startedAt: Date.now() };
          const captured = submittedPrompt.safeParse(body.submitted_prompt);
          this.options.authoringPrompt?.(captured.success ? captured.data : undefined);
          this.update('editing', 'Claude is working on your processing idea.');
        } finally { this.reserving = false; }
        return this.json(response, 200, { ok: true });
      }
      if (path === '/api/authoring/finish') {
        const started = this.authoring;
        this.authoring = undefined;
        if (body.aborted) this.update('cancelled', 'Editing was interrupted. Prepare when you are ready.');
        else if (started && this.options.fingerprint() !== started.fingerprint) this.startPreparation(started.startedAt);
        else if (started) this.update('idle', 'No new processing revision was created.');
        this.options.authoringPrompt?.(undefined);
        return this.json(response, 200, { operation: this.operation });
      }
      if (path === '/api/cancel') {
        if (!this.busy) throw new Error('No panel preparation is cancellable. Interrupt an agent tool in Claude.');
        this.busy.abort();
        this.update('cancelling', 'Cancellation requested. A device job already started may still finish; activation stays unchanged.');
        return this.json(response, 200, { ok: true });
      }
      if (path === '/api/prepare') { this.startPreparation(); return this.json(response, 202, { operation: this.operation }); }
      if (path === '/api/panel/select') { await this.panelSelect(body); return this.json(response, 200, { ok: true }); }
      if (path === '/api/panel/format') { await this.panelFormat(body); return this.json(response, 200, { ok: true }); }
      if (this.busy || this.changingDevice || this.options.isPreparing?.() || this.authoring) throw new Error('Wait for editing and device operations to finish.');
      if (path === '/api/group/review') {
        this.reserving = true;
        try { return this.json(response, 200, await this.group.review(body)); }
        finally { this.reserving = false; }
      }
      if (path === '/api/group/execute') {
        this.mutating = true;
        this.update('running-operation', 'Applying the reviewed camera group…');
        void this.group.execute(body.id).then(() => this.update('idle', 'Camera group completed. See each camera’s result.'),
          (error: Error) => this.update('failed', error.message)).finally(() => { this.mutating = false; });
        return this.json(response, 202, { operation: this.operation });
      }
      if (path === '/api/preview/start' || path === '/api/preview/restart') {
        this.mutating = true;
        const camera = this.control.camera ?? '';
        this.captureAttempt = { camera, startedAt: Date.now() };
        const restart = path === '/api/preview/restart';
        try {
          await this.capture.start(body, camera, restart ? 'restart' : 'start');
          if (restart) this.previews.reset(camera);
        } catch (error) {
          this.captureAttempt.error = error instanceof Error ? error.message : String(error);
          throw error;
        } finally { this.mutating = false; }
        return this.json(response, 202, { state: 'waiting', message: 'Preview waiting for camera capture.' });
      }
      if (path === '/api/camera') {
        this.reserving = true;
        try {
          await this.control.selectCamera(String(body.camera ?? ''));
          this.options.camera = this.control.camera ?? '';
          this.options.selectCamera(this.options.camera);
          // Release the outgoing camera; the next frame request opens the selected one.
          this.previews.releaseExcept(SINGLE_HOLDER, new Set([this.options.camera]));
        } finally { this.reserving = false; }
        return this.json(response, 200, { camera: this.options.camera });
      }
      if (path === '/api/panel/analysis/review') {
        return this.json(response, 200, await this.control.review(parse(tileAction, body)));
      }
      if (path === '/api/review') return this.json(response, 200, await this.control.review({ action: body.action as ControlAction, digest: body.digest, camera: this.control.camera }));
      if (path === '/api/disconnected/review') {
        if (typeof body.camera !== 'string') throw new Error('Choose a disconnected analysis to stop');
        return this.json(response, 200, await this.control.review({ action: 'stop', camera: body.camera }));
      }
      if (path === '/api/cleanup/review') {
        if (!Array.isArray(body.digests) || !body.digests.every((value: unknown) => typeof value === 'string')) throw new Error('Select packages to review');
        return this.json(response, 200, await this.control.reviewCleanup(body.digests, body.includeUnusedCache === true));
      }
      if (path === '/api/execute') {
        this.mutating = true;
        this.update('running-operation', 'Applying your reviewed change on the device…');
        // Worker startup can take a minute. Return promptly to native mod hosts,
        // whose HTTP calls have a shorter deadline; status carries the outcome.
        void this.control.execute(String(body.id ?? '')).then(() => {
          this.update('idle', 'Device operation completed.');
        }, (error: Error) => this.update('failed', error.message)).finally(() => { this.mutating = false; });
        return this.json(response, 202, { operation: this.operation });
      }
      return this.json(response, 404, { error: 'Unknown operation' });
    } catch (error) { return this.json(response, error instanceof RequestError ? error.status : 409, { error: (error as Error).message }); }
  }
}
