import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';

const starters = readFileSync(new URL('../../control-ui/starters.js', import.meta.url), 'utf8');
const source = starters + readFileSync(new URL('../../control-ui/app.js', import.meta.url), 'utf8')
  .replace(/pollStatus\(\); pollFrame\(\);\s*$/, '');
const camera = '/dev/v4l/by-path/current', disconnected = '/dev/v4l/by-path/old';
const digest = 'a'.repeat(64);

function envelope(id: string | undefined, extra: object = {}) {
  const frame = id === undefined ? null : { camera: id, jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'), width: 2, height: 2, receivedAt: Date.now(), sequence: 1, kind: 'raw', ...extra };
  return Response.json({ frames: { [camera]: frame } });
}

function fixture(options: { modern?: boolean; wrongCamera?: boolean; reviewError?: boolean; frameResponse?: Promise<Response>; statusResponses?: Promise<Response>[] } = {}) {
  const calls: { path: string; body?: { camera?: string; action?: string } }[] = [];
  const elements = new Map<string, { textContent: string; hidden: boolean; replaceChildren(...children: unknown[]): void; append(...children: unknown[]): void }>();
  const element = (id: string) => {
    let value = elements.get(id);
    if (!value) { value = { textContent: '', hidden: false, replaceChildren() {}, append() {} }; elements.set(id, value); }
    return value;
  };
  const snapshot = { camera, cameras: [
    { id: camera, discovered: true, state: {} },
    { id: disconnected, discovered: false, state: { active: { digest } } },
  ], operation: { state: 'failed', message: `analytics is already active on ${disconnected}` },
  hasProject: true, candidate: { digest, dirty: false, currentSession: true } };
  const ui: {
    reviewDisconnected(camera: string): Promise<void>;
    guide(value: typeof snapshot, candidate: { ready: boolean }, state: { active?: { digest: string } }): { title: string; message: string; blocked?: boolean; action?: string; starters?: [string, string][] };
    setup(value: typeof snapshot): void;
    pending(): { camera: string; action: string } | undefined;
    health(value: object, state: object): { word: string; tone: string; warning?: string };
    frameTime(value: number): void;
    analysisRecovery(value: object, state: object): { state: string; restart: { digest: string; ready: boolean; reason?: string } | null };
    recoveryText(value: object, state: object): { title: string; message: string; button: string };
    renderConfirm(value: object, state: object, where: string): void;
    reviewRestart(): Promise<void>;
    acceptSnapshot(value: object | undefined): void;
    setPending(value: object): void;
    frameState(): { time: number; camera: string; epoch: number };
    pollFrame(): Promise<void>;
    refresh(): Promise<void>;
    invalidateView(): void;
    current(): { camera?: string };
    muteRender(): void;
  } = runInNewContext(source + '\n({ reviewDisconnected, guide, health, analysisRecovery, recoveryText, renderConfirm, reviewRestart, acceptSnapshot, pollFrame, refresh, invalidateView, current: () => snapshot, muteRender: () => { render = () => {}; }, setPending: (value) => { pending = value; }, frameState: () => ({ time: lastFrame, camera: viewCamera, epoch: frameEpoch }), frameTime: (value) => { lastFrame = value; }, setup: (value) => { acceptSnapshot(value); }, pending: () => pending })', {
    URLSearchParams, AbortSignal, Blob, atob, setTimeout: () => 0, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} }, location: { search: '', hash: '' },
    sessionStorage: { getItem: () => 'test-token' },
    document: { getElementById: element, createElement: () => ({ append() {} }), addEventListener() {} },
    fetch: async (path: string, init: RequestInit) => {
      if (path === '/api/panel/frames' && options.frameResponse) return options.frameResponse;
      if (path === '/api/status' && options.statusResponses?.length) return options.statusResponses.shift()!;
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ path, body });
      if (path === '/api/disconnected/review' && !options.modern) return Response.json({ error: 'Unknown operation' }, { status: 404 });
      if (path === '/api/review' && options.reviewError) return Response.json({ error: 'camera activation changed' }, { status: 409 });
      return Response.json(path === '/api/camera' ? { camera: body.camera }
        : { action: 'stop', camera: options.wrongCamera ? camera : disconnected, revision: 1, digest });
    },
  });
  ui.setup(snapshot);
  return { ui, snapshot, calls, element };
}

it('the current server reviews disconnected stop directly without changing selection or executing', async () => {
  const f = fixture({ modern: true });
  await f.ui.reviewDisconnected(disconnected);
  assert.deepEqual(f.calls.map((call) => call.path), ['/api/disconnected/review']);
  assert.equal(f.ui.pending()?.camera, disconnected);
  assert.equal(f.ui.pending()?.action, 'stop');
});

it('a previous-session candidate and test failure offer the demo chooser until current work is claimed', () => {
  const { ui, snapshot } = fixture();
  const saved = { ...snapshot, demo: { options: [{ label: 'Person detector', prompt: 'Detect people' }] },
    candidate: { digest, dirty: false, currentSession: false }, operation: { state: 'failed', message: 'Old test failure' } };
  const step = ui.guide(saved, { ready: false }, {});
  assert.equal(step.title, 'Choose a demo');
  assert.equal(step.action, undefined);
  assert.equal(ui.guide({ ...saved, candidate: { ...saved.candidate, currentSession: true } }, { ready: false }, {}).title, 'That didn’t work');
  assert.equal(ui.guide({ ...saved, operation: { state: 'idle', message: '' }, candidate: { digest: undefined, dirty: true, currentSession: true } } as any,
    { ready: false }, {}).title, 'New analysis not tested yet');
});

it('live camera preview is healthy without an analysis or a prepared project', () => {
  const f = fixture();
  f.ui.frameTime(Date.now());
  assert.equal(f.ui.health({ camera, state: { raw_previews: {} }, preview: { kind: 'raw' } }, {}).word, 'Camera live');
});

it('raw camera faults are shown instead of an idle or healthy detector', () => {
  const f = fixture();
  const health = f.ui.health({ camera, state: { raw_previews: { [camera]: { fault: { message: 'camera disconnected' } } } } }, {});
  assert.equal(health.word, 'Camera unavailable');
  assert.equal(health.warning, 'camera disconnected');
  assert.equal(health.tone, 'error');
});

it('the legacy server reviews the exact disconnected camera and restores the detected selection without executing', async () => {
  const f = fixture();
  await f.ui.reviewDisconnected(disconnected);
  assert.deepEqual(f.calls, [
    { path: '/api/disconnected/review', body: { camera: disconnected } },
    { path: '/api/camera', body: { camera: disconnected } },
    { path: '/api/review', body: { action: 'stop' } },
    { path: '/api/camera', body: { camera } },
  ]);
  assert.equal(f.ui.pending()?.camera, disconnected);
});

it('a legacy review failure still restores selection and a mismatched review is never presented', async () => {
  for (const options of [{ reviewError: true }, { wrongCamera: true }]) {
    const f = fixture(options);
    await assert.rejects(f.ui.reviewDisconnected(disconnected), /activation changed|camera changed/);
    assert.deepEqual(f.calls.at(-1), { path: '/api/camera', body: { camera } });
    assert.equal(f.ui.pending(), undefined);
    assert.ok(!f.calls.some((call) => call.path === '/api/execute'));
  }
});

it('the known disconnected-slot conflict directs stop first instead of offering another run', () => {
  const f = fixture();
  const step = f.ui.guide(f.snapshot, { ready: true }, {});
  assert.equal(step.blocked, true);
  assert.equal(step.action, undefined);
  assert.match(step.title, /Stop the disconnected/);
  assert.match(step.message, /then run/);
  f.snapshot.operation.message = 'some other operation failed';
  const failed = f.ui.guide(f.snapshot, { ready: true }, {});
  assert.equal(failed.blocked, undefined);
  assert.match(failed.message, /No analysis is running on this camera/);
  assert.ok(!failed.message.includes('keeps running'));
});

it('the demo WebUI offers exactly its two frozen recipe prompts in empty and running projects', () => {
  const f = fixture();
  const options = [
    { id: 'person-detector', label: 'Person detector', prompt: 'Restore exact bundled person-detector.' },
    { id: 'three-zone-entries', label: 'Three-zone entries', prompt: 'Restore exact bundled three-zone-entries.' },
  ];
  const snapshot = { ...f.snapshot, operation: { state: 'idle', message: '' }, hasProject: false, demo: { options } };
  for (const state of [{}, { active: { digest } }]) {
    const step = f.ui.guide(snapshot, { ready: true }, state);
    assert.equal(step.title, 'Choose a demo');
    assert.deepEqual(Array.from(step.starters ?? [], (item) => Array.from(item)), options.map((item) => [item.label, item.prompt]));
    assert.equal(step.starters?.length, 2);
  }
});

const savedDigest = 'b'.repeat(64);
function recoverySnapshot(preview = 'live', analysis = 'faulted', kind = 'raw') {
  return { camera, cameras: [{ id: camera, discovered: true }], state: { cameras: {} },
    recovery: { schema_version: 1, camera: 'detected',
      preview: { state: preview, kind, last_frame_at: preview === 'live' ? Date.now() : null, retry_at: null },
      analysis: { state: analysis, fault: { message: 'no video for 60 s', time: 1 },
        restart: { digest: savedDigest, ready: true } } } };
}

it('camera health stays current while a previous analysis fault remains separately stopped', () => {
  const f = fixture();
  const state = { active: { digest: savedDigest }, fault: { message: 'camera disconnected' } };
  const live = f.ui.health(recoverySnapshot(), state);
  assert.equal(live.word, 'Camera live · no analysis running');
  assert.equal(live.tone, 'success');
  assert.equal(live.warning, undefined);
  const waiting = f.ui.health(recoverySnapshot('reconnecting'), state);
  assert.equal(waiting.word, 'Camera detected · no analysis running');
  assert.match(waiting.warning ?? '', /reconnecting/);
  assert.ok(!waiting.warning?.includes('disconnected'));
});

it('a replacement camera sees USB-port history separately from its live preview and new candidate', async () => {
  const f = fixture();
  const state = { active: { digest: savedDigest }, run: null, fault: { message: 'historical source timeout' } };
  const value = { ...recoverySnapshot(), candidate: { digest }, packages: [{ digest, ready: true }, { digest: savedDigest, ready: true }],
    state: { cameras: { [camera]: state } } };
  f.ui.acceptSnapshot(value);
  const card = f.ui.recoveryText(value, state);
  assert.equal(card.title, 'Saved analysis for this USB port');
  assert.equal(card.button, 'Run saved analysis on current camera');
  assert.match(card.message, /does not confirm the identity/);
  assert.equal(f.calls.length, 0);
  await f.ui.reviewRestart();
  assert.deepEqual(f.calls, [{ path: '/api/review', body: { action: 'apply', digest: savedDigest } }]);
  f.ui.setPending({ action: 'apply', camera, digest: savedDigest, activeDigest: savedDigest, revision: 7 });
  f.ui.renderConfirm(value, state, 'the current camera');
  assert.equal(f.element('confirm-title').textContent, 'Run the saved analysis on the current camera?');
  assert.equal(f.element('confirm-yes').textContent, 'Run saved analysis on current camera');
  assert.match(f.element('confirm-message').textContent, /exact saved package and camera revision/);
  assert.ok(!f.calls.some((call) => call.path === '/api/execute'));
});

it('fresh raw video does not establish processed analysis output or revive a historical fault', () => {
  const f = fixture();
  const state = { active: { digest: savedDigest }, run: { state: 'running' }, fault: { message: 'old fault' } };
  assert.equal(f.ui.health(recoverySnapshot('live', 'running'), state).word, 'Camera live · analysis waiting');
  assert.equal(f.ui.health(recoverySnapshot('live', 'running', 'processed'), state).word, 'Live');
});

it('restart review names the saved analysis rather than an unrelated new candidate and never executes', async () => {
  const f = fixture();
  f.ui.acceptSnapshot({ ...recoverySnapshot(), candidate: { digest }, packages: [{ digest, ready: true }, { digest: savedDigest, ready: true }],
    state: { cameras: { [camera]: { active: { digest: savedDigest }, run: null } } } });
  await f.ui.reviewRestart();
  assert.deepEqual(f.calls, [{ path: '/api/review', body: { action: 'apply', digest: savedDigest } }]);
  assert.ok(!f.calls.some((call) => call.path === '/api/prepare' || call.path === '/api/execute'));
});

it('restart is blocked for an unprepared or nondefault-config saved analysis', async () => {
  const f = fixture();
  for (const active of [{ digest: savedDigest }, { digest: savedDigest, config: { changed: true } }]) {
    const state = { active, run: null };
    const value = { camera, cameras: [{ id: camera, discovered: true }], packages: [{ digest: savedDigest, ready: !!active.config }], state: { cameras: { [camera]: state } } };
    f.ui.acceptSnapshot(value);
    assert.equal(f.ui.analysisRecovery(value, state).restart?.ready, false);
    await assert.rejects(f.ui.reviewRestart(), /saved analysis changed/);
  }
  assert.equal(f.calls.length, 0);
});

it('disconnect, reconnect and new selection clear old frames and stale confirmation without mutation', () => {
  const f = fixture();
  f.ui.frameTime(Date.now());
  f.ui.setPending({ action: 'apply', camera, digest });
  f.ui.acceptSnapshot({ cameras: [] });
  assert.equal(f.ui.frameState().time, 0);
  assert.equal(f.ui.pending(), undefined);
  assert.equal(f.ui.frameState().camera, '');
  f.ui.acceptSnapshot({ camera, cameras: [{ id: camera, discovered: true }] });
  assert.equal(f.ui.frameState().camera, camera);
  assert.equal(f.ui.frameState().time, 0);
  f.ui.frameTime(Date.now());
  f.ui.acceptSnapshot({ camera: disconnected, cameras: [{ id: disconnected, discovered: true }] });
  assert.equal(f.ui.frameState().time, 0);
  assert.equal(f.calls.length, 0);
});

it('a frame response from the old selection is discarded after a camera change', async () => {
  let respond: (value: Response) => void = () => {};
  const frameResponse = new Promise<Response>((resolve) => { respond = resolve; });
  const f = fixture({ frameResponse });
  const pendingFrame = f.ui.pollFrame();
  f.ui.acceptSnapshot({ camera: disconnected, cameras: [{ id: disconnected, discovered: true }] });
  respond(envelope(camera));
  await pendingFrame;
  assert.equal(f.ui.frameState().time, 0);
  assert.equal(f.ui.frameState().camera, disconnected);
});

it('a missing advertised raw-preview capability is explained without calling a detected camera disconnected', () => {
  const f = fixture();
  const reason = 'This device does not advertise raw camera preview. Restart a ready analysis using its reviewed control, or update the device FrameLab runtime.';
  const value = recoverySnapshot('reconnecting');
  const status = f.ui.health({ ...value, recovery: { ...value.recovery, preview: { ...value.recovery.preview, reason } } }, {});
  assert.equal(status.word, 'Camera detected · no analysis running');
  assert.equal(status.warning, reason);
  assert.equal(f.calls.length, 0);
});

it('frame envelopes for another camera, or without identity, are rejected', async () => {
  for (const identity of [disconnected, undefined]) {
    const f = fixture({ frameResponse: Promise.resolve(envelope(identity)) });
    f.ui.acceptSnapshot(recoverySnapshot());
    await f.ui.pollFrame();
    assert.equal(f.ui.frameState().time, 0);
  }
});

it('an old status reply cannot restore the selection after an explicit camera switch starts', async () => {
  let respond: (response: Response) => void = () => {};
  const old = new Promise<Response>((resolve) => { respond = resolve; });
  const f = fixture({ statusResponses: [old] });
  f.ui.muteRender();
  const request = f.ui.refresh();
  f.ui.invalidateView();
  f.ui.acceptSnapshot({ camera: disconnected, cameras: [{ id: disconnected, discovered: true }] });
  respond(Response.json(f.snapshot));
  await request;
  assert.equal(f.ui.current().camera, disconnected);
});

it('out-of-order status responses cannot replace the newer camera snapshot', async () => {
  let respond: (response: Response) => void = () => {};
  const old = new Promise<Response>((resolve) => { respond = resolve; });
  const next = { ...fixture().snapshot, camera: disconnected, cameras: [{ id: disconnected, discovered: true }] };
  const f = fixture({ statusResponses: [old, Promise.resolve(Response.json(next))] });
  f.ui.muteRender();
  const first = f.ui.refresh();
  await f.ui.refresh();
  respond(Response.json(f.snapshot));
  await first;
  assert.equal(f.ui.current().camera, disconnected);
});
