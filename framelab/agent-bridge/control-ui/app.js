/* Human controls for any agent, in the KonteX application style: camera and health, the live
   result, four separate readings, any problem in the device's own words, one next step, and one
   list of what can run on this camera. Every camera change goes through a confirmation bound to
   an exact revision. No agent turn is needed for controls. */
const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const fragment = location.hash.slice(1);
if (fragment) { sessionStorage.setItem('thorvision-token', fragment); history.replaceState(null, '', location.pathname + location.search); }
const token = fragment || sessionStorage.getItem('thorvision-token') || '';
// A host may name the agent driving this page; otherwise copy stays agent-neutral.
const agentName = (query.get('agent') || '').replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 24);
const agent = agentName || 'your agent';
const Agent = agentName || 'Your agent';
const possessive = agentName ? agentName + '’s' : 'your agent’s';

let snapshot, offline = { title: 'Connecting…', message: 'Starting the FrameLab service. This page retries by itself.' };
let pending, locked = false, notice = '', frameUrl, lastFrame = 0, videoSince;
let cameraSignature = '', listSignature = '', startersSignature = '', askSignature = '';
let pick, problemAction, offlineSignature = '';
let viewCamera, frameEpoch = 0, statusEpoch = 0;
let editingCapture;
// One viewer per tab. heldCamera is the camera this tab last asked the bridge to preview.
function newViewerId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
const viewer = newViewerId();
let frameSeq = 0, heldCamera, lastSequence, pageGone = false;
let pageVisible = !document.hidden, pageEpoch = 0, frameTimer;
function clearFrame() {
  frameEpoch++; lastFrame = 0; videoSince = undefined; lastSequence = undefined; releaseViewer();
  if (frameUrl) URL.revokeObjectURL(frameUrl);
  frameUrl = undefined;
  $('frame').removeAttribute?.('src'); $('frame').hidden = true; $('empty').hidden = false;
}
function invalidateView() { statusEpoch++; clearFrame(); pending = undefined; editingCapture = undefined; }
function acceptSnapshot(value) {
  const camera = value?.cameras.find((item) => item.discovered && item.id === value.camera)?.id || '';
  if (viewCamera !== undefined && viewCamera !== camera) { clearFrame(); pending = undefined; editingCapture = undefined; }
  viewCamera = camera; snapshot = value;
}


class ApiError extends Error { constructor(message, status) { super(message); this.status = status; } }
async function api(path, body) {
  const response = await fetch('/api/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(result.error || `The device answered ${response.status}.`, response.status);
  return result;
}
async function act(work) {
  if (locked) return;
  locked = true; notice = ''; render();
  try { await work(); await refresh(); } catch (e) { notice = e.message; }
  finally { locked = false; render(); }
}
async function review(body) { pending = await api('review', body); }
async function reviewRestart() {
  const state = snapshot?.state.cameras[snapshot.camera], restart = analysisRecovery(snapshot, state || {}).restart;
  if (!restart?.ready || restart.digest !== state?.active?.digest) throw new Error('The saved analysis changed. Review its current status before restarting.');
  await review({ action: 'apply', digest: restart.digest });
}
async function reviewDisconnected(camera) {
  let reviewed;
  try { reviewed = await api('disconnected/review', { camera }); }
  catch (error) {
    if (!(error instanceof ApiError) || error.message !== 'Unknown operation') throw error;
    const selected = snapshot.cameras.find((c) => c.discovered && c.id === snapshot.camera)?.id;
    let switched = false;
    try {
      await api('camera', { camera }); switched = true;
      reviewed = await api('review', { action: 'stop' });
    } finally {
      if (switched && selected && selected !== camera) await api('camera', { camera: selected });
    }
  }
  if (reviewed?.action !== 'stop' || reviewed.camera !== camera) throw new Error('The camera changed while reviewing. Review the disconnected analysis again.');
  pending = reviewed;
}

// Presentation: the scientist's words first, exact identities only under Technical details.
const cameraName = (name = '') => name.includes(': ') ? name.slice(name.lastIndexOf(': ') + 2) : name;
function ago(seconds) {
  if (!seconds) return '';
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 60 * 24) return Math.round(minutes / 60) + ' h ago';
  return Math.round(minutes / 60 / 24) + ' d ago';
}
function describe(digest, fallback) {
  const item = snapshot?.packages.find((p) => p.digest === digest);
  const when = ago(item?.report?.time), version = item?.manifest?.version;
  return { name: item?.manifest?.name || fallback || 'Analysis', note: [version && 'version ' + version, when && 'tested ' + when].filter(Boolean).join(' · ') };
}
// Shared with the camera grid; see starters.js.
const { STARTERS, CHANGE, demoStarters, copyText: copy } = globalThis.FrameLabStarters;

// Is processing healthy? Problems are always named, never left for the user to infer.
function analysisRecovery(s, state) {
  if (s.recovery) return s.recovery.analysis;
  const stopped = !!state.active && !['starting', 'running'].includes(state.run?.state);
  const saved = s.packages?.find((item) => item.digest === state.active?.digest);
  const configReady = !Object.keys(state.active?.config || {}).length;
  return { state: stopped ? state.fault ? 'faulted' : 'stopped' : state.run?.state || 'none', history_scope: historyScope(s), fault: state.fault || null,
    restart: stopped ? { digest: state.active.digest, ready: saved?.ready === true && configReady,
      reason: !configReady ? 'This saved analysis uses a configuration that must be prepared before restarting.'
        : 'Prepare this saved analysis for the current device runtime before restarting it.' } : null };
}
function historyScope(s, camera = s.camera) {
  return camera === s.camera && s.recovery?.analysis.history_scope
    || (camera?.startsWith('/dev/v4l/by-path/') ? 'usb-port' : camera ? 'camera-id' : 'unknown');
}
function recoveryText(s, state) {
  const recovery = analysisRecovery(s, state), port = historyScope(s) === 'usb-port';
  return { title: port ? 'Saved analysis for this USB port'
      : recovery.state === 'faulted' ? 'Previous analysis stopped after a fault' : 'Previous analysis is stopped',
    message: port ? 'No analysis is running. This saved analysis belongs to the USB connection; it does not confirm the identity of the connected camera. '
      + (recovery.restart?.ready ? 'Review it before using it with this camera. A new candidate is kept separate.' : recovery.restart?.reason || '')
      : recovery.restart?.ready ? 'You can restart the exact saved analysis after reviewing it. A new candidate is kept separate.' : recovery.restart?.reason || '',
    button: port ? 'Run saved analysis on current camera' : 'Review restart' };
}
function recoveryHealth(s, state) {
  const recovery = s.recovery;
  if (!recovery) return;
  if (recovery.camera !== 'detected') return { word: recovery.camera === 'discovery-unavailable' ? 'Camera discovery unavailable'
    : recovery.camera === 'selection-required' ? 'Choose a camera' : 'No camera detected', tone: 'warning' };
  const live = recovery.preview.state === 'live';
  const stopped = ['stopped', 'faulted'].includes(recovery.analysis.state);
  if (stopped) return { word: historyScope(s) === 'usb-port'
      ? live ? 'Camera live · no analysis running' : 'Camera detected · no analysis running'
      : live ? 'Camera live · analysis stopped' : 'Camera detected · analysis stopped', tone: live && historyScope(s) === 'usb-port' ? 'success' : 'warning',
    warning: live ? undefined : recovery.preview.reason || 'Camera detected. FrameLab is reconnecting the video. No analysis is running.' };
  if (recovery.analysis.state === 'starting') return { word: 'Starting analysis…', tone: 'warning' };
  if (!live) return { word: recovery.preview.state === 'reconnecting' ? 'Reconnecting video…' : 'Connecting camera…', tone: 'warning',
    warning: recovery.preview.reason || (recovery.preview.state === 'reconnecting' ? 'No fresh preview frames. FrameLab is reconnecting automatically.' : undefined) };
  if (recovery.preview.kind === 'raw' && recovery.analysis.state === 'running') return { word: 'Camera live · analysis waiting', tone: 'warning',
    warning: 'Camera video is live. Waiting for processed analysis video.' };
  if (recovery.preview.kind === 'raw' || recovery.analysis.state === 'none') return { word: 'Camera live', tone: 'success' };
  if (state.run?.below_target) return { word: 'Slower than target', tone: 'warning',
    warning: `Processing is below its target of ${state.run.target_fps} frames per second. The caption shows the current rate.` };
  return { word: 'Live', tone: 'success' };
}
function previousFault(fault) {
  if (!fault) return '';
  const time = Number.isFinite(fault.time) ? ` (${new Date(fault.time * 1000).toLocaleString()})` : '';
  return 'Saved fault' + time + ': ' + (fault.message || JSON.stringify(fault));
}

function health(s, state) {
  const shared = recoveryHealth(s, state);
  if (shared) return shared;
  const run = state.run, fault = state.fault || run?.fault;
  if (fault && !['starting', 'running'].includes(run?.state)) return { word: lastFrame && Date.now() - lastFrame < 5000
    ? 'Camera live · analysis stopped' : 'Camera detected · analysis stopped', tone: 'warning' };
  if (!state.active) {
    const raw = s.state?.raw_previews?.[s.camera];
    if (raw?.fault) return { word: 'Camera unavailable', tone: 'error', warning: raw.fault.message || String(raw.fault) };
    if (lastFrame && Date.now() - lastFrame < 5000) return { word: 'Camera live', tone: 'success' };
    videoSince ??= Date.now();
    return Date.now() - videoSince < 10000
      ? { word: 'Connecting camera…', tone: 'subtle' }
      : { word: 'Camera unavailable', tone: 'warning', warning: 'No new camera video. Check that the camera is connected and streaming.' };
  }
  if (run?.state === 'starting') return { word: 'Starting…', tone: 'warning' };
  if (run?.state !== 'running') return { word: 'Not running', tone: 'error', warning: 'The analysis is installed but not processing video' + (run?.state ? ` (status: ${run.state}).` : '.') };
  // Health follows the video this page actually shows. A page that has just opened has no
  // frame yet; that is not a stall until it lasts.
  if (lastFrame) videoSince = undefined; else videoSince ??= Date.now();
  if (!lastFrame && Date.now() - videoSince < 10000) return { word: 'Connecting video…', tone: 'subtle' };
  if (Date.now() - lastFrame > 5000) return { word: 'Video paused', tone: 'warning', warning: 'No new video for a few seconds. The camera or the analysis may have stalled.' };
  if (run.below_target) return { word: 'Slower than target', tone: 'warning',
    warning: `Processing is below its target of ${run.target_fps} frames per second. The caption shows the current rate.` };
  return { word: 'Live', tone: 'success' };
}
// The next step: one card, chosen from backend facts. Readiness stays the backend's decision.
function disconnectedBlocker(s, state) {
  if (state.active || s.operation?.state !== 'failed' || !s.operation.message?.includes('analytics is already active on ')) return;
  return s.cameras.find((c) => !c.discovered && c.state?.active && s.operation.message.includes(c.id));
}
function guide(s, candidate, state) {
  const op = s.operation?.state;
  if (s.canCancel || op === 'preparing' || op === 'cancelling') return { title: 'Testing on the camera…', tone: 'busy', message: s.operation.message, cancel: true };
  if (op === 'running-operation') return { title: 'Switching the camera…', tone: 'busy', message: s.operation.message };
  if (s.authoring) return { title: `${Agent} is working on your request…`, tone: 'busy', message: 'When the change is finished, it is tested on the camera automatically.' };
  if (disconnectedBlocker(s, state)) return { title: 'Stop the disconnected analysis first', tone: 'warning', blocked: true,
    message: 'An analysis is still assigned to a camera that is no longer detected. Stop it under “Analyses on disconnected cameras” below, then run your analysis on the connected camera.' };
  const digest = s.candidate?.digest;
  const fresh = freshCandidate(s, state);
  if (op === 'failed' && s.candidate?.currentSession !== false && (fresh || !candidate?.ready)) return { title: 'That didn’t work', tone: 'error',
    message: s.operation.message + (state.active ? ' The current analysis stays on this camera.' : ' No analysis is running on this camera.'),
    action: candidate?.ready && !s.candidate?.dirty ? 'run' : 'prepare',
    starters: [[`Ask ${agent} to fix it`, `The last test on the camera failed with this error: ${s.operation.message} Please fix the analysis and test it again.`]] };
  if (fresh && candidate?.ready && !s.candidate.dirty) return { title: 'New analysis ready', tone: 'suggestion',
    message: `${describe(digest, s.candidate.name).name} passed a test run on ${candidate.report?.frames ?? 'the'} sample frames. Run it, then check the result in the live video.`, action: 'run' };
  if (fresh) return { title: 'New analysis not tested yet', message: op === 'cancelled' ? s.operation.message : 'Test it on the camera before running it.', action: 'prepare' };
  if (state.active) return { title: s.demo ? 'Choose a demo' : 'What would you like to change?', message: `Pick a starting point to copy, or describe the change in ${possessive} chat.`, starters: demoStarters(s) || [CHANGE, ...STARTERS] };
  return { title: s.demo ? 'Choose a demo' : `Tell ${agent} what to analyse`, message: `Pick a starting point. It is copied for you to paste into ${possessive} chat, edit and send.`, starters: demoStarters(s) || STARTERS };
}

// Task starters: this page cannot type into an agent's chat, so it copies the request.
const COPY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>';
// The confirmation lives on the starter itself, so nothing covers the video or the controls.
function starterButton([label, request], index, all) {
  const button = document.createElement('button');
  const show = (icon, text) => { button.innerHTML = icon; button.append(text); };
  show(COPY_ICON, label);
  if (all[0] === CHANGE && index === 0) button.className = 'lead';
  button.onclick = async () => {
    const done = await copy(request);
    // Embedded hosts often block the clipboard: then the request is shown, selected, to copy by hand.
    $('copy-fallback').hidden = done;
    if (!done) { button.closest('.card')?.append($('copy-fallback')); $('copy-text').value = request; $('copy-text').focus(); $('copy-text').select(); return; }
    show(CHECK_ICON, `Copied. Paste it into ${possessive} chat`); button.classList.add('copied');
    $('copy-status').textContent = `Copied. Paste it into ${possessive} chat, edit it, then send.`;
    clearTimeout(button.reset);
    button.reset = setTimeout(() => { show(COPY_ICON, label); button.classList.remove('copied'); $('copy-status').textContent = ''; }, 4000);
  };
  return button;
}
const NEW_LINK = [`Ask ${agent} for a new link`, 'Open the FrameLab panel again and give me the new link.'];
// Screen readers hear a status only when it changes.
function say(id, value) { if ($(id).textContent !== value) $(id).textContent = value; }

// Confirmation: one focused sheet in plain sentences, until the user answers.
function renderConfirm(s, state, where) {
  const showing = !$('confirm').hidden;
  const target = pending.action === 'stop' ? undefined : describe(pending.digest, s.candidate?.name);
  const now = pending.activeDigest ? describe(pending.activeDigest, state.active?.name) : undefined;
  const tested = s.packages.find((p) => p.digest === pending.digest)?.report;
  // Same-named analyses are told apart by version and when they were tested.
  const label = (item) => item.name + (target && now && target.name === now.name && item.note ? ` (${item.note})` : '');
  const restarting = pending.action === 'apply' && pending.digest === pending.activeDigest;
  const reusingPort = restarting && historyScope(s, pending.camera) === 'usb-port'
    && !['starting', 'running'].includes(state.run?.state);
  const copy = {
    apply: reusingPort ? ['Run the saved analysis on the current camera?', 'Run saved analysis on current camera', [
      `${target?.name || 'The saved analysis'} is saved for this USB connection. Confirm it is appropriate for the connected camera.`,
      'The exact saved package and camera revision are checked again. The new candidate is unchanged.']]
      : restarting ? [`Restart ${target?.name || 'the saved analysis'} on ${where}?`, 'Restart analysis', [
      'This restarts the exact saved analysis. The new candidate is unchanged.',
      'The camera and analysis revision are checked again before restarting.']]
      : [`Run ${target && pending.digest !== s.candidate?.digest ? label(target) : 'the new analysis'} on ${where}?`, 'Run on camera', [
      now ? `It replaces ${label(now)}. You can switch back to it afterwards.` : 'Nothing is running on this camera now.',
      tested?.passed && `It passed a test run on ${tested.frames} sample frames. Check the result in the live video.`]],
    rollback: [`Go back to the previous analysis on ${where}?`, 'Go back', [
      `${target ? label(target) : 'The previous analysis'} replaces ${now ? label(now) : 'what is running now'}. You can switch again afterwards.`]],
    stop: [`Stop the analysis on ${where}?`, 'Stop analysis', [
      `${now?.name || 'The running analysis'} stops. It stays on the device, so you can run it again later.`]],
  }[pending.action];
  $('confirm-title').textContent = copy[0];
  $('confirm-message').textContent = copy[2].filter(Boolean).join(' ');
  $('confirm-yes').textContent = copy[1];
  $('confirm-yes').disabled = locked;
  $('confirm').hidden = false;
  if (!showing) $('confirm-no').focus();
}
function cancelConfirm() { pending = undefined; $('confirm').hidden = true; render(); }

// Four readings that never merge: camera, video, the running analysis, the new analysis.
const GLYPHS = {
  ok: '<circle cx="6" cy="6" r="4.2" fill="currentColor"/>',
  none: '<circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  todo: '<circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 2"/>',
  warn: '<path d="M6 1.4 11.2 10.4H.8Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 5v2.6M6 8.9v.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  bad: '<rect x="1.6" y="1.6" width="8.8" height="8.8" rx="1" fill="currentColor"/><path d="M4.2 4.2l3.6 3.6M7.8 4.2 4.2 7.8" stroke="#232323" stroke-width="1.4" stroke-linecap="round"/>',
  ready: '<circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.6 6.2 5.3 7.9 8.5 4.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
};
function freshCandidate(s, state) {
  const digest = s.candidate?.digest;
  return !!(s.hasProject && s.candidate?.currentSession !== false && (s.candidate?.dirty
    || digest && digest !== state.active?.digest && digest !== state.previous?.digest));
}
function readings(s, cam, state, candidate, previewLive) {
  const recovery = cam ? analysisRecovery(s, state) : undefined, op = s.operation?.state, fresh = freshCandidate(s, state);
  const idlePort = recovery && !recovery.fault && historyScope(s) === 'usb-port';
  return [
    cam ? ['ok', 'Detected'] : ['warn', s.cameraDiscoveryError ? 'Discovery unavailable' : 'Not detected'],
    !cam ? ['none', 'No video'] : previewLive ? ['ok', 'Live'] : s.recovery?.preview.state === 'reconnecting' ? ['warn', 'Reconnecting'] : ['none', 'Connecting'],
    !cam ? ['none', 'Unknown'] : recovery.state === 'running' ? state.run?.below_target ? ['warn', 'Running · below target'] : ['ok', 'Running']
      : recovery.state === 'starting' ? ['busy', 'Starting'] : recovery.state === 'faulted' ? ['bad', 'Stopped after a fault']
      : recovery.state === 'stopped' && !idlePort ? ['warn', 'Stopped'] : ['none', 'None running'],
    s.canCancel || op === 'preparing' || op === 'cancelling' ? ['busy', 'Testing…'] : s.authoring ? ['busy', 'Being changed']
      : op === 'failed' && s.hasProject && s.candidate?.currentSession !== false && (fresh || !candidate?.ready) ? ['bad', 'Failed']
      : fresh && candidate?.ready && !s.candidate.dirty ? ['ready', 'Passed test'] : fresh ? ['todo', 'Not tested'] : ['none', 'None waiting'],
  ];
}
function showReadings(values) {
  ['camera', 'video', 'analysis', 'candidate'].forEach((key, index) => {
    const cell = $('r-' + key), [kind, word] = values[index];
    if (cell.dataset.kind !== kind || !cell.querySelector('.glyph').childElementCount && GLYPHS[kind]) {
      cell.dataset.kind = kind;
      cell.querySelector('.glyph').innerHTML = GLYPHS[kind] ? `<svg viewBox="0 0 12 12">${GLYPHS[kind]}</svg>` : '';
    }
    say('r-' + key + '-word', word);
  });
}

// A problem is always shown in the device's own words, with a way to hand it to the agent.
function problemOf(s, state, step, cam, current) {
  const ask = (text) => [`Ask ${agent} to fix it`, text];
  if (notice) return { tone: 'error', title: 'That didn’t go through', message: notice,
    ask: ask(`An action in the FrameLab panel did not go through. The error was: ${notice} Please check what is wrong and tell me what to do next.`) };
  if (step.tone === 'error') return { tone: 'error', title: step.title, fromStep: true,
    lead: state.active ? 'The current analysis stays on this camera.' : 'No analysis is running on this camera.',
    message: s.operation.message, action: step.action, label: step.action === 'run' ? 'Run on camera' : 'Test again', primary: true, ask: step.starters[0] };
  const recovery = cam && analysisRecovery(s, state);
  if (!recovery?.restart) return;
  const card = recoveryText(s, state), fault = recovery.fault, text = fault && (fault.message || JSON.stringify(fault));
  // A fault saved for a USB port is history; it may belong to a camera that is no longer there.
  return { tone: fault && historyScope(s) !== 'usb-port' ? 'error' : 'subtle', title: card.title, lead: card.message, message: text || '',
    time: fault && Number.isFinite(fault.time) ? fault.time : undefined,
    action: recovery.restart.ready ? 'restart' : undefined, label: historyScope(s) === 'usb-port' ? card.button : 'Restart analysis',
    ask: fault ? ask(`The analysis ${current?.name || 'on the camera'} stopped with this fault: ${text} Please find the cause, fix the analysis and test it again.`) : undefined };
}
const currentDigest = () => snapshot?.state.cameras[snapshot.camera]?.active?.digest || '';

function render() {
  const readiness = $('device-readiness');
  if (readiness) {
    readiness.textContent = snapshot?.readiness?.message || '';
    readiness.hidden = !readiness.textContent;
  }
  const view = !snapshot ? (offline.error ? 'offline' : 'connecting') : pending ? 'confirm' : 'main';
  document.body.dataset.view = view;
  if (!snapshot) {
    $('offline').hidden = false; $('confirm').hidden = true;
    $('camera-name').textContent = 'ThorVision FrameLab'; $('camera').hidden = true;
    say('health', offline.expired ? 'Link expired' : offline.error ? 'Offline' : 'Connecting…'); $('health').dataset.tone = offline.error ? 'error' : 'subtle';
    $('offline-title').textContent = offline.title; $('offline-message').textContent = offline.message;
    // The error itself is shown, not hidden: it is what the user needs to read or pass on.
    $('offline-error').hidden = !offline.error; $('offline-error').textContent = offline.error || '';
    // Reconnecting cannot revive a rejected link; the one way forward is asking for a new one.
    $('reconnect').hidden = !offline.error || offline.expired;
    const help = offline.expired ? NEW_LINK : offline.error ? [`Ask ${agent} to check the connection`,
      `The FrameLab panel cannot reach the ThorVision service. The error was: ${offline.error} Please check the bridge and the camera device, and tell me what to do.`] : undefined;
    const hs = JSON.stringify(help || null);
    if (hs !== offlineSignature) { $('offline-starters').replaceChildren(...(help ? [starterButton(help, 0, [help])] : [])); offlineSignature = hs; }
    $('offline-starters').hidden = !help;
    return;
  }
  $('offline').hidden = true;
  const s = snapshot, busy = locked || s.busy || s.authoring;
  const detected = s.cameras.filter((c) => c.discovered);
  const cam = detected.find((c) => c.id === s.camera), state = cam ? s.state.cameras[cam.id] || {} : {};
  const where = cam ? cameraName(cam.name) : 'this camera';
  const candidate = s.packages.find((p) => p.digest === s.candidate?.digest);
  const current = state.active && describe(state.active.digest, state.active.name);
  const blocker = disconnectedBlocker(s, state);
  const status = blocker ? { word: 'Blocked', tone: 'warning' } : health(s, state);

  // 1. Camera and its health
  const cs = JSON.stringify(detected.map((c) => [c.id, c.name]));
  if (cs !== cameraSignature) { $('camera').replaceChildren(new Option('Choose a camera', ''), ...detected.map((c) => new Option(cameraName(c.name), c.id))); cameraSignature = cs; }
  const choose = detected.length > 1;
  $('camera').hidden = !choose; $('camera').value = s.camera || ''; $('camera').disabled = busy || !!pending;
  $('camera-name').hidden = choose; $('camera-name').textContent = cam ? cameraName(cam.name) : 'No camera selected';
  document.title = `${cam ? cameraName(cam.name) : 'Camera'} · ThorVision FrameLab`;
  say('health', locked ? 'Working…' : !cam ? s.cameraDiscoveryError ? 'Camera discovery unavailable' : 'No camera selected' : status.word); $('health').dataset.tone = locked ? 'warning' : status.tone;

  // 2. The result, and the four readings
  const run = state.run?.state === 'running' ? state.run : undefined;
  const rawPreview = s.preview?.kind === 'raw' || !state.active;
  const previewLive = s.recovery ? s.recovery.preview.state === 'live' : lastFrame && Date.now() - lastFrame < 5000;
  const capture = s.capture;
  const currentFormat = capture?.current;
  if (!currentFormat || editingCapture !== currentFormat.revision || !capture.choices.length) editingCapture = undefined;
  const editing = !!editingCapture;
  $('capture-current').hidden = !cam || !currentFormat;
  $('capture-current-label').textContent = currentFormat ? 'Current format: ' + currentFormat.label : '';
  $('capture-edit').hidden = editing || !capture?.choices?.length;
  $('capture-edit').disabled = busy || !!pending;
  $('capture-controls').hidden = !cam || !capture?.choices?.length || !(editing || !currentFormat && ['available', 'fault'].includes(capture.state));
  $('capture-start').textContent = editing ? 'Restart camera' : 'Start camera preview';
  $('capture-cancel').hidden = !editing;
  $('capture-impact').hidden = !editing;
  const formats = $('capture-format'), formatsKey = JSON.stringify([s.camera, editingCapture, capture?.choices || []]);
  if (formats.dataset.key !== formatsKey) {
    formats.replaceChildren(...(editing ? [new Option('Choose a format', '')] : []), ...(capture?.choices || []).map((choice) => new Option(choice.label, choice.id)));
    formats.dataset.key = formatsKey;
  }
  formats.disabled = busy || !!pending;
  $('capture-start').disabled = busy || !!pending || !formats.value;
  $('capture-status').hidden = !cam || !capture || previewLive && !(currentFormat && !capture.choices.length);
  $('capture-status').textContent = capture?.message || '';
  $('caption').textContent = !previewLive ? cam ? 'No live preview image yet.' : 'No camera selected.' : rawPreview
    ? 'Live camera preview · no analysis is running on this image.'
    : current
    ? [current.name, run?.processed_fps != null && run.processed_fps.toFixed(1) + ' FPS', run?.latency_ms_p95 != null && Math.round(run.latency_ms_p95) + ' ms delay'].filter(Boolean).join(' · ')
    : 'No analysis is running on this camera.';
  say('warning', status.warning || ''); $('warning').hidden = !status.warning; $('warning').dataset.tone = status.tone;
  $('frame').alt = `Live ${rawPreview ? 'camera' : 'analysis'} video from ${where}`;
  $('empty').textContent = !cam ? 'Connect and select a camera to see live video.'
    : capture && !previewLive ? capture.message
    : s.recovery?.preview.reason ? 'Camera detected. Preview is not ready.'
    : s.recovery?.preview.state === 'reconnecting' ? 'Reconnecting camera video…' : 'Connecting to the camera…';
  const values = readings(s, cam, state, candidate, previewLive);
  showReadings(values);
  $('op').textContent = s.operation?.message || '';

  if (pending && !busy) {
    const reviewed = s.cameras.find((c) => c.id === pending.camera);
    renderConfirm(s, reviewed?.state || state, reviewed?.discovered ? cameraName(reviewed.name) : 'the disconnected camera');
  }
  else if (pending && locked) $('confirm-yes').disabled = true;
  else $('confirm').hidden = true;

  // 3. Any problem, in the device's own words
  const step = !cam ? { title: s.cameraDiscoveryError ? 'Camera discovery unavailable' : detected.length ? 'Choose a camera' : 'No camera detected',
    message: s.cameraDiscoveryError ? 'FrameLab could not read the connected cameras. Check the device connection and try again.' : detected.length ? 'Choose a connected camera above.' : 'Connect a camera to continue.' } : guide(s, candidate, state);
  const problem = problemOf(s, state, step, cam, current);
  $('problem').hidden = !problem;
  if (problem) {
    $('problem').dataset.tone = problem.tone;
    say('problem-title', problem.title);
    $('problem-lead').textContent = problem.lead || ''; $('problem-lead').hidden = !problem.lead;
    $('problem-message').textContent = problem.message; $('problem-message').hidden = !problem.message;
    $('problem-meta').textContent = problem.time ? `Saved by the device on ${new Date(problem.time * 1000).toLocaleString()}.` : ''; $('problem-meta').hidden = !problem.time;
    problemAction = problem.action;
    $('problem-action').hidden = !problem.action; $('problem-action').textContent = problem.label || '';
    $('problem-action').className = problem.primary ? 'primary' : ''; $('problem-action').disabled = busy || !!pending || (problem.action === 'run' && !cam);
    const as = JSON.stringify(problem.ask || null);
    if (as !== askSignature) { $('problem-ask').replaceChildren(...(problem.ask ? [starterButton(problem.ask, 0, [])] : [])); askSignature = as; }
  } else { askSignature = ''; problemAction = undefined; }

  // 4. The next step
  const stepShown = !problem?.fromStep;
  $('step').hidden = !stepShown;
  $('step').dataset.tone = step.tone || 'subtle';
  $('step-title').textContent = step.title; $('step-message').textContent = step.message || ''; $('step-message').hidden = !step.message;
  const runnable = !busy && step.action === 'run' && !!cam, testable = !busy && step.action === 'prepare', cancellable = step.cancel && s.canCancel;
  $('run').hidden = !runnable; $('prepare').hidden = !testable; $('cancel-job').hidden = !cancellable; $('cancel-job').disabled = locked;
  $('step-actions').hidden = !(runnable || testable || cancellable);
  const starters = !busy && stepShown && step.starters || [];
  const ss = JSON.stringify(starters);
  if (ss !== startersSignature) { $('starters').replaceChildren(...starters.map(starterButton)); startersSignature = ss; $('copy-fallback').hidden = true; }
  $('starters').hidden = !starters.length;

  // 5. Analysis on this camera: none, or any analysis that passed its test
  const ready = s.packages.filter((p) => p.ready && (!s.demo || s.demo.options.some((item) => item.digest === p.digest)));
  const active = state.active?.digest || '';
  const entries = [['', 'No analysis', 'The camera shows its plain video.'],
    ...(active && !ready.some((p) => p.digest === active) ? [[active, current.name, current.note]] : []),
    ...ready.map((p) => { const d = describe(p.digest); return [p.digest, d.name, d.note]; })]
    // Two saved analyses that would read the same are told apart by a short id.
    .map((entry, index, all) => all.some((other, at) => at !== index && other[1] === entry[1] && other[2] === entry[2])
      ? [entry[0], entry[1], [entry[2], entry[0].slice(0, 8)].filter(Boolean).join(' · ')] : entry);
  if (pick !== undefined && (pick === active || !entries.some(([digest]) => digest === pick))) pick = undefined;
  const chosen = pick ?? active, changed = chosen !== active;
  const ls = JSON.stringify([entries, active, values[2][1]]);
  if (ls !== listSignature) {
    $('analysis-list').replaceChildren(...entries.map(([digest, name, note]) => {
      const row = document.createElement('label'); row.className = 'opt' + (digest === active ? ' on' : '');
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'analysis', value: digest });
      input.onchange = () => { pick = input.value; render(); };
      const text = document.createElement('span'), title = document.createElement('b'), sub = document.createElement('small');
      title.textContent = name;
      sub.textContent = digest !== active ? note : digest ? `${values[2][1]} · on camera` : 'On camera now. ' + note;
      text.append(title, sub); row.append(input, text); return row;
    }));
    listSignature = ls;
  }
  for (const input of $('analysis-list').querySelectorAll('input')) { input.checked = input.value === chosen; input.disabled = busy || !!pending || !cam; }
  $('stop').hidden = busy || !state.active;
  $('switch').textContent = changed && chosen === '' ? 'Stop analysis' : 'Switch analysis';
  $('switch').disabled = busy || !!pending || !cam || !changed || !!step.blocked;
  $('analysis-help').textContent = !cam ? 'Connect a camera to switch analyses.'
    : step.blocked ? 'Stop the analysis on the disconnected camera first.'
    : changed ? 'Nothing changes on the camera until you confirm.'
    : ready.length ? 'Pick another entry to switch. Only analyses that passed a test run are listed.'
    : `No saved analyses are ready for the current device runtime. Ask ${agent} to prepare and test one.`;

  const disconnected = s.cameras.filter((c) => !c.discovered && c.state?.active);
  $('disconnected').hidden = !disconnected.length;
  if (blocker) $('disconnected').open = true;
  $('disconnected-analyses').replaceChildren(...disconnected.map((c) => {
    const button = document.createElement('button');
    button.textContent = `Stop ${describe(c.state.active.digest, c.state.active.name).name}`;
    button.disabled = busy || !!pending;
    button.onclick = () => act(() => reviewDisconnected(c.id));
    return button;
  }));
}

async function refresh() {
  let request = ++statusEpoch;
  try {
    const value = await api('status');
    if (request !== statusEpoch) return;
    acceptSnapshot(value); offline = {};
    const detected = snapshot.cameras.filter((c) => c.discovered);
    if (!pending && !locked && !snapshot.busy && !snapshot.authoring && detected.length === 1 && snapshot.camera !== detected[0].id) {
      invalidateView(); request = statusEpoch;
      await api('camera', { camera: detected[0].id });
      if (request !== statusEpoch) return;
      const selected = await api('status');
      if (request !== statusEpoch) return;
      acceptSnapshot(selected);
    }
  }
  catch (e) {
    if (request !== statusEpoch) return;
    clearFrame(); pending = undefined; acceptSnapshot(undefined);
    offline = !token || e.status === 401
      ? { title: 'This link has expired', message: `Ask ${agent} to open the FrameLab panel again. It gives you a fresh link.`, error: e.message || 'No access token in the link.', expired: true }
      : { title: 'Not connected', message: 'The ThorVision service did not answer. Check that the bridge is running and the camera is reachable. This page retries every few seconds, or press Reconnect.', error: e.message };
  }
  render();
}
// An expired link cannot recover by itself; an unreachable device is retried more slowly.
let statusTimer;
async function pollStatus() {
  clearTimeout(statusTimer);
  if (!pageVisible || offline.expired) return;
  const epoch = pageEpoch;
  await refresh();
  if (epoch === pageEpoch && !offline.expired) statusTimer = setTimeout(pollStatus, snapshot ? 1500 : 5000);
}
// Release this tab's preview subscription now. Any later response is dropped by the seq bump.
function releaseViewer(keepalive = false) {
  if (!heldCamera) return;
  heldCamera = undefined;
  const request = ++frameSeq;
  fetch('/api/panel/release', { method: 'POST', keepalive,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ viewer, seq: request }), ...(keepalive ? {} : { signal: AbortSignal.timeout(8000) }) })
    .catch(() => {});
}
function frameBlob(jpeg) {
  const comma = jpeg.startsWith('data:') ? jpeg.indexOf(',') : -1;
  const bytes = Uint8Array.from(atob(comma >= 0 ? jpeg.slice(comma + 1) : jpeg), (ch) => ch.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
}
async function pollFrame() {
  if (!pageVisible || offline.expired) return;
  const pageAtRequest = pageEpoch;
  try {
    // A hidden or departing page renews nothing and has already released its viewer.
    if (locked || document.hidden || pageGone) { releaseViewer(); return; }
    if (snapshot?.cameras.some((c) => c.discovered && c.id === snapshot.camera)) {
      const epoch = frameEpoch, camera = snapshot.camera, request = ++frameSeq;
      heldCamera = camera;
      const response = await fetch('/api/panel/frames', { method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewer, seq: request, slots: [camera, null], visible: [camera] }), signal: AbortSignal.timeout(8000) });
      if (response.ok) {
        const envelope = (await response.json().catch(() => ({})))?.frames?.[camera];
        if (request !== frameSeq || epoch !== frameEpoch || camera !== snapshot?.camera || document.hidden || pageGone) return;
        if (envelope && envelope.camera === camera && typeof envelope.jpeg === 'string') {
          const time = Number(envelope.receivedAt), sequence = Number(envelope.sequence);
          const older = Number.isFinite(sequence) && lastSequence !== undefined && sequence <= lastSequence;
          if (Number.isFinite(time) && time > 0 && time !== lastFrame && !older) {
            let blob;
            try { blob = frameBlob(envelope.jpeg); } catch { return; }
            const url = URL.createObjectURL(blob); $('frame').src = url;
            if (frameUrl) URL.revokeObjectURL(frameUrl); frameUrl = url; lastFrame = time;
            if (Number.isFinite(sequence)) lastSequence = sequence;
          }
        }
      }
    } else { releaseViewer(); if (lastFrame) clearFrame(); }
  } catch {} finally {
    const fresh = Date.now() - lastFrame < 5000;
    $('frame').hidden = !fresh; $('empty').hidden = fresh;
    if (pageAtRequest === pageEpoch && !offline.expired) frameTimer = setTimeout(pollFrame, 200);
  }
}

$('reconnect').onclick = () => { offline = { title: 'Connecting…', message: 'Reaching the FrameLab service.' }; render(); pollStatus(); };
$('camera').onchange = () => {
  // act() renders synchronously and resets the selector, so read the choice first.
  const camera = $('camera').value;
  return act(async () => { invalidateView(); await api('camera', { camera }); });
};
$('prepare').onclick = () => act(() => api('prepare', {}));
$('capture-edit').onclick = () => { editingCapture = snapshot.capture.current.revision; render(); };
$('capture-format').onchange = () => render();
$('capture-cancel').onclick = () => { editingCapture = undefined; render(); };
$('capture-start').onclick = () => {
  const camera = snapshot.camera, choice = $('capture-format').value, previous = editingCapture;
  return act(async () => {
    if (previous) await api('preview/restart', { camera, choice, previous });
    else await api('preview/start', { camera, choice });
    editingCapture = undefined;
  });
};
$('cancel-job').onclick = () => act(() => api('cancel', {}));
$('run').onclick = () => act(() => review({ action: 'apply', digest: snapshot.candidate.digest }));
$('problem-action').onclick = () => act(() => problemAction === 'restart' ? reviewRestart()
  : problemAction === 'run' ? review({ action: 'apply', digest: snapshot.candidate.digest }) : api('prepare', {}));
$('stop').onclick = () => act(() => review({ action: 'stop' }));
// Picking in the list only selects; the camera changes after this button and the confirmation.
$('switch').onclick = () => act(() => {
  const chosen = pick ?? currentDigest();
  if (chosen === currentDigest()) throw new Error('Pick a different analysis first.');
  return chosen === '' ? review({ action: 'stop' }) : review({ action: 'apply', digest: chosen });
});
$('confirm-no').onclick = cancelConfirm;
$('confirm-yes').onclick = () => act(async () => { const id = pending?.id; pending = undefined; if (id) await api('execute', { id }); });
function updateVisibility() {
  const visible = !pageGone && !document.hidden;
  if (visible === pageVisible) return;
  pageVisible = visible; pageEpoch++;
  if (visible) { pollStatus(); pollFrame(); return; }
  clearTimeout(statusTimer); clearTimeout(frameTimer);
  statusEpoch++; frameEpoch++; releaseViewer(true);
}
document.addEventListener('visibilitychange', updateVisibility);
if (typeof addEventListener === 'function') {
  addEventListener('pagehide', () => { pageGone = true; updateVisibility(); });
  addEventListener('pageshow', () => { pageGone = false; updateVisibility(); });
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && pending && !locked) cancelConfirm(); });
pollStatus(); pollFrame();
