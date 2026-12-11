/* FrameLab camera previews: two stable preview slots per page. Each opened page (tab, pane or
   window) is its own viewer with its own slots. Only the cameras this page actually shows renew
   their frames. A hidden or closing page releases its viewer immediately; the bridge also expires
   unrenewed demand if the page disappears. Status checks never open or keep a stream alive.
   A camera is started only when the user explicitly picks it, through the safe panel select API;
   closing or replacing a preview releases this page's subscription and never stops the device. */
'use strict';
const $ = (id) => document.getElementById(id);
const fragment = location.hash.slice(1);
if (fragment) { sessionStorage.setItem('thorvision-token', fragment); history.replaceState(null, '', location.pathname + location.search); }
const token = fragment || sessionStorage.getItem('thorvision-token') || '';
const SLOTS = 2, FRESH_MS = 5000, FRAME_MS = 250, STATUS_MS = 2000;

function newViewerId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
const viewer = newViewerId();

let status, offline = '', expired = false, notice = '', acting = false;
let slots = [null, null], slotsReady = false, slotEpoch = 0, seq = 0;
let requestedRegion = location.search ? new URLSearchParams(location.search).get('region') : null;
let view = 'grid', focusedSlot = null, menuSlot = null;
let pageVisible = !document.hidden, stopped = false;
let statusEpoch = 0, statusTimer, frameTimer, frameChain = 0, viewerActive = false;
const profileChoices = new Map();
// Example requests: the standard three, or the demo edition's own options. Never both.
let examplesTimer, examplesTries = 0, editingProfile;
let profilesEpoch = 0, catalog = { profiles: [], cameras: [], busy: false, error: '' };
// Per camera: the last image this page showed, and when this page received it.
const frames = new Map();
const zoomedCameras = new Set();

class ApiError extends Error { constructor(message, code) { super(message); this.status = code; } }
async function api(path, body, extra = {}) {
  const response = await fetch('/api/' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', ...extra,
    signal: extra.keepalive ? undefined : AbortSignal.timeout(15000) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(value.error || `The FrameLab service answered ${response.status}.`, response.status);
  return value;
}

// --- Facts about cameras, from the status the backend reports ---------------------------------
const cameraName = (name = '') => name.includes(': ') ? name.slice(name.lastIndexOf(': ') + 2) : name;
const cameraOf = (id) => status?.cameras?.find((c) => c.id === id);
const nameOf = (id) => { const c = cameraOf(id); return c ? cameraName(c.name) || id : 'Camera not detected'; };
const analysisCamera = () => !offline && cameraOf(status?.analysisCamera);
const canChooseAnalysisCamera = () => !acting && !offline && !expired && !status?.busy && !!status?.cameras?.length;
const running = (capture) => !!capture && (!!capture.current || capture.state === 'active' || capture.state === 'live');
const recording = (capture) => !!capture && (capture.recording === true || /recording is enabled/i.test(capture.message || ''));
// The backend restarts a running camera only when the device says recording is off.
const formatLocked = (capture) => recording(capture) || running(capture) && (capture.recording !== false || !capture.choices?.length);
const occupied = () => slots.flatMap((id, slot) => id === null ? [] : [slot]);
function normalizeSlots(value) {
  const next = Array.from({ length: SLOTS }, (_, i) => typeof value?.[i] === 'string' && value[i] ? value[i] : null);
  return next.map((id, i) => id !== null && next.indexOf(id) !== i ? null : id);
}
function freshFrame(id) {
  const f = id === null ? undefined : frames.get(id);
  return f && Date.now() - f.shownAt < FRESH_MS ? f : undefined;
}
// Exactly the cameras this page shows right now; nothing else is renewed.
function visibleCameras() {
  if (!pageVisible || stopped || view !== 'grid') return [];
  const shown = focusedSlot !== null ? [focusedSlot] : occupied();
  return [...new Set(shown.map((slot) => slots[slot]).filter((id) => id !== null))];
}

// --- Frame demand ------------------------------------------------------------------------------
function dropFrame(id) {
  const f = frames.get(id);
  if (f?.url) URL.revokeObjectURL(f.url);
  frames.delete(id);
}
function applyFrames(received, sent) {
  for (const id of sent) {
    if (id === null) continue;
    const envelope = received?.[id];
    if (!envelope || envelope.camera !== id || typeof envelope.jpeg !== 'string') continue;
    const old = frames.get(id), time = Number(envelope.receivedAt);
    if (!Number.isFinite(time) || old && time <= old.time) continue;
    let bytes;
    try { bytes = Uint8Array.from(atob(envelope.jpeg), (ch) => ch.charCodeAt(0)); } catch { continue; }
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    if (old?.url) URL.revokeObjectURL(old.url);
    frames.set(id, { url, blob, source: envelope.source ?? [envelope.width, envelope.height], time, shownAt: Date.now(), width: envelope.width, height: envelope.height, kind: envelope.kind });
  }
}
// One request at a time per purpose; any newer request (including a release) supersedes older ones.
async function requestFrames() {
  const visible = visibleCameras();
  if (!visible.length) return release();
  const request = ++seq, epoch = slotEpoch, sent = slots.slice();
  viewerActive = true;
  try {
    const value = await api('panel/frames', { viewer, seq: request, slots: sent, visible });
    if (request !== seq || epoch !== slotEpoch || stopped) return;
    applyFrames(value.frames, sent);
    if (requestedRegion && freshFrame(requestedRegion)) {
      const camera = requestedRegion; requestedRegion = null;
      void openRegion(camera, slots.indexOf(camera));
    }
  } catch (e) {
    if (request === seq && e.status === 401) expire(e.message);
  }
}
async function release(keepalive = false) {
  if (!viewerActive) return;
  viewerActive = false;
  const request = ++seq;
  try { await api('panel/release', { viewer, seq: request }, keepalive ? { keepalive: true } : {}); } catch { /* best effort */ }
}
function frameLoop() {
  clearTimeout(frameTimer);
  const chain = ++frameChain;
  if (!pageVisible || stopped || !slotsReady) return;
  frameTimer = setTimeout(async () => {
    if (chain !== frameChain) return;
    await requestFrames();
    if (chain !== frameChain) return;
    render(); frameLoop();
  }, FRAME_MS);
}
function haltFrames() { frameChain++; clearTimeout(frameTimer); }

// --- Status: read-only, paused while hidden ------------------------------------------------------
function expire(message) {
  expired = true; offline = message || 'Open the camera panel again from your agent for a fresh link.';
  stopped = true; haltFrames(); clearTimeout(statusTimer);
}
// Catalog polling does not hold a preview lease or change the prompt camera.
async function refreshProfiles() {
  const request = ++profilesEpoch;
  try {
    const value = await api('profiles');
    if (request !== profilesEpoch) return;
    catalog = { ...value, error: '' };
  } catch (e) {
    if (request !== profilesEpoch) return;
    if (e.status === 401) expire(e.message);
    else catalog = { ...catalog, error: e.message || 'Analysis profiles are unavailable.' };
  }
  render();
}
async function refresh() {
  const request = ++statusEpoch;
  if (!stopped) void refreshProfiles();
  try {
    const value = await api('panel/status');
    if (request !== statusEpoch) return;
    status = value; offline = '';
    if (!slotsReady) {
      // Slots come from the server exactly once, after discovery succeeds: remembered running slots
      // (including slots the operator emptied), or the first two already running. A transient
      // discovery error commits nothing and is retried by the next status check.
      if (Array.isArray(value.cameras) && !value.discoveryError) {
        slots = normalizeSlots(value.slots);
        let message = 'Click a camera name to choose what each preview shows.';
        if (requestedRegion) {
          const camera = cameraOf(requestedRegion);
          if (!camera || !running(camera.capture)) {
            message = 'Open a live preview of the requested camera to draw its area.'; requestedRegion = null;
          } else if (!slots.includes(requestedRegion)) {
            // A native editor link is local to this tab; preserve saved grid slots.
            const free = slots.indexOf(null); slots[free < 0 ? 0 : free] = requestedRegion;
          }
        }
        slotEpoch++; slotsReady = true; frameLoop(); say(message);
      } else say('Camera discovery is unavailable. Retrying…');
    }
  } catch (e) {
    if (request !== statusEpoch) return;
    if (!token || e.status === 401) expire(e.message || 'No access token in the link.');
    else offline = e.message || 'The FrameLab service did not answer.';
  }
  render();
}
async function statusLoop() {
  clearTimeout(statusTimer);
  if (!pageVisible || stopped) return;
  await refresh();
  clearTimeout(statusTimer);
  if (pageVisible && !stopped) statusTimer = setTimeout(statusLoop, offline ? 5000 : STATUS_MS);
}

// --- Prompt editor shared by Camera Grid and Analysis Profiles ----------------------------------
let draftBaseline;
function openDraft(request, profile, template, replace = false) {
  if (!replace && draftBaseline !== undefined && !$('prompt-draft').hidden &&
      $('prompt-text').value !== draftBaseline && $('prompt-text').value !== request) {
    templates.restorePicker();
    decision('Replace this draft?', ['The current draft has unsaved changes.'], document.activeElement, 'Replace draft',
      async () => { $('decision').close(); openDraft(request, profile, template, true); });
    return;
  }
  draftBaseline = request;
  if (view === 'grid') $('grid-prompt').open = true;
  editingProfile = profile;
  $('prompt-label').textContent = profile ? 'Edit ' + profileLabel(profile) : 'Analysis prompt';
  $('prompt-text').value = request;
  $('prompt-draft').hidden = false;
  templates.setSource(template);
  clearCopy();
  renderPrompt();
  (analysisCamera() ? $('prompt-text') : $('analysis-camera')).focus();
}
function clearCopy() {
  $('examples-status').textContent = '';
  $('examples-fallback').hidden = true;
}
async function loadExamples() {
  clearTimeout(examplesTimer);
  try {
    const value = await api('demo');
    const examples = FrameLabStarters.demoStarters({ demo: value.demo }) || FrameLabStarters.STARTERS;
    templates.setExamples(examples);
    $('examples-list').append(...examples.map(([label, prompt]) => el('button', {
      type: 'button', text: label, onclick: () => openDraft(prompt),
    })));
  } catch (e) {
    if (!token || e.status === 401) return expire(e.message || 'No access token in the link.');
    if (++examplesTries < 4 && !stopped) examplesTimer = setTimeout(loadExamples, 3000 * examplesTries);
  }
}
function promptCameraLabels(target) {
  return FrameLabStarters.promptCameraLabels(target, status.cameras, slots, cameraName);
}
function renderPrompt() {
  const target = analysisCamera(), text = $('prompt-text').value.trim();
  $('prompt-copy').textContent = target ? 'Copy for the Agent · ' + promptCameraLabels(target).action : 'Copy for the Agent';
  const regionProblem = target && FrameLabStarters.regionPromptProblem(text, target);
  $('prompt-copy').disabled = !target || !text || !canChooseAnalysisCamera() || !!regionProblem;
  templates.renderDraft();
  $('prompt-hint').textContent = !target ? 'Choose the camera the Agent should use to test this draft.'
    : regionProblem || (editingProfile ? 'The Agent prepares a new version for you to review.' : '');
}
async function copyPrompt() {
  const target = analysisCamera();
  const draft = $('prompt-text').value;
  if (!target || !draft.trim() || !canChooseAnalysisCamera() || FrameLabStarters.regionPromptProblem(draft, target)) return;
  const request = FrameLabStarters.bindPrompt(draft, target, promptCameraLabels(target).request);
  const done = await FrameLabStarters.copyText(request);
  if (analysisCamera()?.id !== target.id || $('prompt-text').value !== draft) return;
  $('examples-status').textContent = done ? 'Copied. Not yet recorded as submitted.'
    : 'The request is ready to copy below.';
  $('examples-fallback').hidden = done;
  if (!done) {
    $('examples-copy').value = request;
    $('examples-copy').focus(); $('examples-copy').select();
  }
}

function renderAnalysisPicker() {
  const picker = $('analysis-camera');
  const cameras = status?.cameras || [];
  const options = cameras.map(camera => [camera.id, promptCameraLabels(camera).picker]);
  const key = JSON.stringify(options);
  if (picker.dataset.key !== key) {
    picker.replaceChildren(new Option(cameras.length ? 'Choose a camera' : 'No cameras available', ''),
      ...options.map(([id, label]) => new Option(label, id)));
    picker.dataset.key = key;
  }
  picker.value = analysisCamera()?.id ?? '';
  picker.disabled = !canChooseAnalysisCamera();
  renderPrompt();
}

async function chooseAnalysisCamera(camera) {
  if (!canChooseAnalysisCamera() || !cameraOf(camera) || analysisCamera()?.id === camera) {
    renderAnalysisPicker();
    return;
  }
  clearCopy();
  await act(async () => {
    const chosen = await api('camera', { camera });
    status = { ...status, analysisCamera: chosen.camera };
    await refresh();
  });
}

// --- User actions ------------------------------------------------------------------------------
function say(text) { $('status').textContent = text; }
// Runs one user action at a time. Resolves true when it succeeded, false when it failed (the error
// is shown), and null when another action was still running and this one did nothing.
async function act(work) {
  if (acting) return null;
  acting = true; notice = ''; render();
  try { await work(); return true; }
  catch (e) { notice = e.message; if (e.status === 401) expire(e.message); return false; }
  finally { acting = false; render(); }
}
// Slot choices are saved one at a time, in the order they were made, so a slow older save can
// never land after a newer one. A save still waiting to be sent is skipped once a newer choice
// exists. Resolves to an error message, or '' once this choice (or a newer one) is saved.
let saveChain = Promise.resolve(), saveGeneration = 0;
function persistSlots(snapshot) {
  const generation = ++saveGeneration;
  saveChain = saveChain.then(async () => {
    if (generation !== saveGeneration) return '';
    try { await api('panel/slots', { slots: snapshot }); return ''; }
    catch (e) { if (e.status === 401) expire(e.message); return e.message || 'The FrameLab service did not answer.'; }
  });
  return saveChain;
}
// Commits slots on this page and queues saving them; frames are requested by the caller.
function setSlots(next) {
  const before = slots;
  slots = normalizeSlots(next); slotEpoch++;
  for (const id of before) if (id !== null && !slots.includes(id)) dropFrame(id);
  if (slots.some((id) => id === null)) focusedSlot = null;
  return persistSlots(slots.slice());
}
// One ordered frames request with the new slots: the bridge drops this page's demand for cameras
// that left the slots before it acquires the cameras that joined. Then wait for the save.
async function commitSlots(next) {
  const saving = setSlots(next);
  render();
  await requestFrames();
  const failed = await saving;
  if (failed) throw new Error(`The preview layout was not saved: ${failed}`);
}
// Choosing a camera for a slot. Closing, moving or swapping cameras already shown here starts
// nothing, so it commits at once. A camera new to this page is first selected through the backend
// (attach if running, safe start if idle); the slots change only once it accepts, so a rejected
// camera never replaces a live preview, is never saved and never has frames requested.
async function assign(slot, camera) {
  if (acting) return;
  closeMenu();
  const previous = slots[slot], other = camera === null ? -1 : slots.indexOf(camera);
  if (other === slot) { render(); $('trigger-' + slot)?.focus?.(); return; }
  const next = slots.slice();
  if (other !== -1) next[other] = previous;
  next[slot] = camera;
  if (camera === null || other !== -1) {
    const ok = await act(() => commitSlots(next));
    if (ok !== null) say(camera === null ? `Preview ${slot + 1} closed.` + (recording(cameraOf(previous)?.capture) ? ' Recording continues.' : '')
      : previous === null ? `Moved ${nameOf(camera)} to preview ${slot + 1}.` : 'Swapped cameras between previews 1 and 2.');
  } else {
    const name = nameOf(camera), starts = !running(cameraOf(camera)?.capture);
    let selected = false;
    say(`${starts ? 'Starting' : 'Opening'} ${name} for preview ${slot + 1}…`);
    const ok = await act(async () => {
      await api('panel/select', { camera });
      selected = true;
      await commitSlots(next);
    });
    if (ok) say(`${starts ? 'Starting' : 'Showing'} ${name} in preview ${slot + 1}.`);
    else if (ok === false) say(selected ? `Showing ${name} in preview ${slot + 1}, but this choice was not saved.`
      : `${name} could not be opened. Preview ${slot + 1} is unchanged.`);
  }
  $('trigger-' + slot)?.focus?.();
}
function setView(next) {
  if (next === view) return;
  view = next; closeMenu();
  $(view === 'grid' ? 'grid-prompt' : 'profile-prompt').append($('prompt-content'));
  if (view !== 'grid') { haltFrames(); void release(true); }
  else frameLoop();
  say(view === 'grid' ? 'Click a camera name to choose what each preview shows.' : '');
  render();
}
function focusSlot(slot) {
  const previous = focusedSlot;
  focusedSlot = slot; closeMenu(); render(); frameLoop();
  if (slot === null) { $('focus-' + previous)?.focus?.(); say('Both previews are visible.'); }
  else { $('back-grid')?.focus?.(); say(`Focused on ${nameOf(slots[slot])}. Press Escape to return to the grid.`); }
}

// --- Camera menu (per slot) ----------------------------------------------------------------------
function openMenu(slot) { menuSlot = menuSlot === slot ? null : slot; render(); if (menuSlot !== null) menuItems()[0]?.focus?.(); }
function closeMenu() { menuSlot = null; }
function menuItems() { return $('menu')?.querySelectorAll?.('button[data-menu-item]') ?? []; }
function menuOptions(slot) {
  const current = slots[slot];
  return (status?.cameras || []).map((camera) => {
    const position = slots.indexOf(camera.id);
    const effect = position === slot ? 'Selected'
      : position !== -1 ? (current === null ? 'Move from preview ' : 'Swap with preview ') + (position + 1)
      : running(camera.capture) ? 'Open here' : camera.capture?.state === 'available' ? 'Open here · starts camera' : 'Open here';
    return { id: camera.id, name: cameraName(camera.name) || camera.id, effect, current: position === slot,
      note: recording(camera.capture) ? 'Recording' : '' };
  });
}
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node[key] = value;
    else if (key.startsWith('data-') || key.startsWith('aria-') || key === 'role') node.setAttribute(key, String(value));
    else node[key] = value;
  }
  node.append(...children.filter((child) => child !== undefined && child !== null && child !== false));
  return node;
}
// Re-render without churn: a node is rebuilt only when what it shows changes, so focus, open
// selects and keyboard position survive the frame and status ticks.
const cache = new Map();
function keyed(name, key, build) {
  const hit = cache.get(name);
  if (hit && hit.key === key) return hit.node;
  const node = build();
  cache.set(name, { key, node });
  return node;
}
function setChildren(parent, nodes) {
  const now = Array.from(parent.children ?? []);
  if (now.length === nodes.length && now.every((node, i) => node === nodes[i])) return;
  parent.replaceChildren(...nodes);
}
function cameraTrigger(slot, compact = false) {
  const id = slots[slot];
  return el('button', { type: 'button', class: 'camera-trigger' + (compact ? ' compact' : ''), id: 'trigger-' + slot, 'data-slot-trigger': slot,
    'aria-haspopup': 'true', 'aria-expanded': String(menuSlot === slot), 'aria-controls': 'menu',
    'aria-label': id === null ? `Add camera to preview ${slot + 1}` : `Change camera for preview ${slot + 1}, ${nameOf(id)}`,
    onclick: () => openMenu(slot) },
  ...(id === null ? [el('span', { text: '+ Add camera' })] : [el('span', { class: 'name', text: nameOf(id) }), el('span', { class: 'chevron', 'aria-hidden': 'true' })]));
}
let openMenuNode;
function renderMenu() {
  const host = menuSlot === null ? undefined : $('menu-host-' + menuSlot);
  if (menuSlot === null || !host) { openMenuNode?.remove?.(); openMenuNode = undefined; return; }
  const slot = menuSlot, options = menuOptions(slot);
  const menu = keyed('menu', JSON.stringify([slot, options, slots[slot], acting, status?.discoveryError]), () => buildMenu(slot, options));
  if (openMenuNode && openMenuNode !== menu) openMenuNode.remove?.();
  if (menu.parentNode !== host) host.append(menu);
  openMenuNode = menu;
}
function buildMenu(slot, options) {
  return el('div', { id: 'menu', class: 'camera-menu', role: 'group', 'aria-labelledby': 'menu-title' },
    el('header', {}, el('h3', { id: 'menu-title', text: `Camera for preview ${slot + 1}` }),
      el('button', { type: 'button', class: 'dismiss-menu', text: 'Done', onclick: () => { closeMenu(); render(); $('trigger-' + slot)?.focus?.(); } })),
    options.length ? el('div', { class: 'camera-options' }, ...options.map((o) => el('button', { type: 'button', class: 'camera-option', 'data-menu-item': 'camera',
      'data-camera': o.id, 'aria-current': o.current ? 'true' : undefined, disabled: acting, onclick: () => assign(slot, o.id) },
    el('strong', { text: o.name }), el('small', { text: [o.effect, o.note].filter(Boolean).join(' · ') }))))
      : el('p', { class: 'meta menu-empty', text: status?.discoveryError || 'No cameras detected.' }),
    slots[slot] === null ? undefined : el('div', { class: 'menu-foot' },
      el('button', { type: 'button', 'data-menu-item': 'close', disabled: acting, text: 'Close this preview', onclick: () => assign(slot, null) })));
}

// --- Rendering -----------------------------------------------------------------------------------
function signals(id) {
  const capture = cameraOf(id)?.capture, live = !!freshFrame(id);
  return el('span', { class: 'signals' },
    el('span', { class: 'signal ' + (live ? 'live' : 'off'), text: live ? 'Live' : cameraOf(id) ? 'Waiting for video' : 'Not detected' }),
    recording(capture) ? el('span', { class: 'signal recording', text: 'Recording' }) : undefined);
}
async function openRegion(id, slot) {
  const frame = freshFrame(id), camera = cameraOf(id);
  if (!frame || !camera) return say('Wait for a live camera frame to draw an area.');
  const preview = 'Preview ' + (slot + 1), name = preview + ' · ' + nameOf(id);
  const original = JSON.stringify(camera.region ?? null);
  const unavailable = current => {
    if (slots[slot] !== id) return 'This preview now shows another camera. Close the editor and reopen the intended view.';
    if (stateOf(id)?.digest) return 'Stop the analysis on this camera before changing its area.';
    const live = freshFrame(id);
    if (offline || expired || !current || !running(current.capture))
      return 'This camera is disconnected or unavailable. Reconnect it before confirming.';
    if (!live) return 'Waiting for a live frame from this camera before confirming.';
    if (JSON.stringify(current.region ?? null) !== original)
      return 'The saved area changed in another panel. Reopen it to review the latest area.';
    const format = current.capture.current;
    if (!FrameLabRegions.sameAspect(frame.source, live.source) ||
      (format?.width && format.height && !FrameLabRegions.sameAspect(frame.source, [format.width, format.height])))
      return 'The source format changed. Close and reopen the editor to capture the current view.';
    return '';
  };
  await FrameLabRegions.open({ name, preview, frame, region: camera.region, unavailable: () => unavailable(cameraOf(id)),
    focus: () => $('region-open-' + slot)?.focus(),
    save: async (region) => {
      const latest = await api('panel/status');
      const reason = unavailable(latest.cameras?.find(c => c.id === id));
      if (reason) throw new Error(reason);
      const result = await api('panel/region', { camera: id, region });
      // Discard a status request that began before this successful write.
      statusEpoch++;
      status = { ...status, cameras: status.cameras.map(c => c.id === id ? { ...c, region: result.region, regionNeedsReview: false } : c) };
      render(); say((region ? 'Area saved for ' : 'Area removed for ') + name + '.');
    },
  });
}
function usableCrop(camera, frame) {
  if (!camera?.region || !frame || offline || expired || stopped || status?.discoveryError ||
      !running(camera.capture) || !Number.isFinite(frame.width) || !Number.isFinite(frame.height) ||
      frame.width <= 0 || frame.height <= 0 || camera.regionNeedsReview ||
      !FrameLabRegions.sameAspect(camera.region.source, frame.source)) return null;
  return FrameLabRegions.cropBounds(camera.region);
}
function tile(slot) {
  const id = slots[slot], camera = id === null ? undefined : cameraOf(id), capture = camera?.capture, frame = freshFrame(id);
  const crop = usableCrop(camera, frame), zoomed = !!crop && zoomedCameras.has(id);
  const key = JSON.stringify([view, slots, focusedSlot, menuSlot === slot, acting, id === null ? '' : nameOf(id), !!camera, !!crop, zoomed,
    id !== null && analysisCamera()?.id === id, profileStripKey(id),
    camera?.region, camera?.regionNeedsReview, !!frame, frame ? [frame.width, frame.height, frame.source] : 0, capture && [capture.state, capture.message, capture.current?.label, capture.choices?.length, recording(capture)],
    slots.map((value) => value === null ? '' : nameOf(value))]);
  const node = keyed('tile-' + slot, key, () => buildTile(slot, crop, zoomed));
  const img = node.querySelector?.('img');
  if (img && frame && img.dataset.url !== frame.url) { img.src = frame.url; img.dataset.url = frame.url; }
  return node;
}
function buildTile(slot, crop, zoomed) {
  const id = slots[slot], number = el('span', { class: 'slot-id', 'aria-label': `Preview ${slot + 1}`, text: String(slot + 1) });
  const article = el('article', { class: 'tile', id: 'tile-' + slot, 'data-tile': slot });
  const menuHost = el('div', { class: 'menu-host', id: 'menu-host-' + slot });
  if (id === null) {
    article.append(el('div', { class: 'tilehead' }, el('div', { class: 'source' }, number, el('span', { class: 'meta', text: 'Empty preview' }))),
      el('div', { class: 'empty-well' }, cameraTrigger(slot)), menuHost);
    return article;
  }
  const camera = cameraOf(id), capture = camera?.capture, frame = freshFrame(id);
  const review = camera?.region && (camera.regionNeedsReview || frame && !FrameLabRegions.sameAspect(camera.region.source, frame.source));
  const selected = analysisCamera()?.id === id;
  if (selected) article.className += ' analysis-selected';
  const well = el('div', { class: 'well' });
  if (frame) {
    const img = el('img', { alt: `Live video from ${nameOf(id)}`, src: frame.url });
    img.dataset.url = frame.url;
    if (frame.width > 0 && frame.height > 0) { img.width = frame.width; img.height = frame.height; }
    well.className += ' has-video';
    if (zoomed) well.append(FrameLabRegions.zoomView(img, camera.region, crop, frame.width, frame.height));
    else {
      well.append(img);
      if (camera?.region && !review) well.append(FrameLabRegions.overlay(frame.width, frame.height, camera.region));
    }
  } else {
    well.append(el('p', { class: 'empty', text: !camera ? 'This camera is no longer detected. Choose another camera or close this preview.'
      : running(capture) ? 'Waiting for video…' : capture?.message || 'Waiting for the camera…' }));
    if (camera && !running(capture) && capture?.choices?.length)
      well.append(el('button', { type: 'button', text: 'Choose format', onclick: (event) => showFormat(id, event.currentTarget) }));
  }
  const actions = el('span', { class: 'tile-actions' });
  if (view === 'grid') {
    if (camera) {
      // A running analysis keeps the area it was built with, so the drawn area stays fixed until it stops.
      const locked = !!stateOf(id)?.digest;
      const label = locked ? 'Area locked' : review ? 'Review area' : camera.region ? 'Edit area' : 'Draw area';
      actions.append(el('button', { type: 'button', id: 'region-open-' + slot, text: label, disabled: locked || !frame || !!offline,
        title: locked ? 'Stop the analysis on this camera to change its area.' : undefined,
        'aria-label': label + ' for ' + nameOf(id), onclick: () => openRegion(id, slot) }));
      if (crop) {
        const zoomLabel = zoomed ? 'Full frame' : 'Zoom to area';
        actions.append(el('button', { type: 'button', id: 'region-zoom-' + slot, text: zoomLabel,
          'aria-label': zoomLabel + ' for ' + nameOf(id), 'aria-pressed': String(zoomed),
          onclick: () => {
            if (zoomedCameras.has(id)) zoomedCameras.delete(id);
            else if (usableCrop(cameraOf(id), freshFrame(id))) zoomedCameras.add(id);
            render(); $('region-zoom-' + slot)?.focus();
          } }));
      }
    }
    if (camera) actions.append(el('button', { type: 'button', text: 'Format', 'aria-label': 'Format for ' + nameOf(id),
      onclick: (event) => showFormat(id, event.currentTarget) }));
    if (slots.every((value) => value !== null)) {
      if (focusedSlot === null) actions.append(el('button', { type: 'button', id: 'focus-' + slot, text: 'Focus', 'aria-label': `Focus ${nameOf(id)}`, onclick: () => focusSlot(slot) }));
      else {
        const other = slot === 0 ? 1 : 0;
        actions.append(el('span', { class: 'focus-navigation' },
          el('button', { type: 'button', id: 'view-other', text: `View ${nameOf(slots[other])}`, onclick: () => focusSlot(other) }),
          el('button', { type: 'button', id: 'back-grid', text: 'Back to grid', onclick: () => focusSlot(null) })));
      }
    }
  }
  article.append(el('div', { class: 'tilehead' }, el('div', { class: 'source' }, number, cameraTrigger(slot)),
    el('div', { class: 'tile-state' }, ...(selected ? [el('span', { class: 'analysis-badge', text: 'Camera for Agent prompt' })] : []), signals(id))), well,
    el('div', { class: 'tilefoot' }, el('span', { class: 'meta', text: capture?.current?.label || (running(capture) ? 'Format managed by the device' : 'Not started') }),
      camera && el('span', { class: 'region-state ' + (review ? 'warning' : 'meta'), text: review ? 'Area needs review' : camera.region ? 'Area saved' : 'No area' }), actions),
    camera && profileStrip(id), menuHost);
  return article;
}
const profileOf = (digest) => catalog.profiles.find(profile => profile.digest === digest);
const profileNumber = (profile) => '#' + String(profile.number).padStart(2, '0');
const profileLabel = (profile) => [profileNumber(profile) + ' ' + profile.name, profile.version && 'v' + profile.version].filter(Boolean).join(' · ');
const stateOf = (id) => catalog.cameras.find(camera => camera.id === id);
const analysisBusy = () => acting || offline || status?.busy || !!catalog.busy || !!catalog.error;
const profileStripKey = (id) => [stateOf(id), catalog.profiles.map(p => [p.digest, p.number, p.name, p.version, p.ready]), analysisBusy()];
const onCameras = (digest) => catalog.cameras.filter(camera => camera.digest === digest);
const selectControl = (select) => el('span', { class: 'select-control' }, select);
let decisionFocus;

function decision(title, lines, trigger, label, action, danger = false) {
  $('decision-title').textContent = title;
  const close = el('button', { type: 'button', text: action ? 'Cancel' : 'Close',
    onclick: () => $('decision').close() });
  const confirm = action && el('button', { type: 'button', class: danger ? 'danger' : 'primary', text: label,
    onclick: async () => {
      confirm.disabled = true;
      const ok = await act(action);
      if (ok && $('decision').open) $('decision').close();
      else if ($('decision').open) {
        confirm.disabled = false;
        problem.textContent = notice;
      }
    } });
  const problem = el('p', { class: 'warning', role: 'alert' });
  $('decision-body').replaceChildren(...lines.map(line => typeof line === 'string' ? el('p', { text: line }) : line),
    problem, el('div', { class: 'actions' }, close, confirm));
  decisionFocus = trigger?.isConnected ? trigger : undefined;
  if (!$('decision').open) $('decision').showModal();
}
function showFormat(id, trigger) {
  const capture = cameraOf(id)?.capture;
  if (!capture) return;
  const live = running(capture), current = capture.current, choices = capture.choices || [];
  const title = 'Format for ' + nameOf(id);
  const detail = recording(capture) ? 'Format locked while recording.' : capture.message || 'Format is managed by the device.';
  if (formatLocked(capture) || !choices.length || capture.state === 'waiting') return decision(title, [detail], trigger);
  const baseline = live ? choices.find(c => c.id === current?.id || c.label === current?.label)?.id : capture.savedChoice;
  const field = el('select', { 'aria-label': 'Camera format' }, new Option('Choose a format', ''),
    ...choices.map(choice => new Option(choice.label, choice.id)));
  field.value = baseline || '';
  decision(title, [selectControl(field), live
    ? 'Changing the format briefly interrupts video and analysis on this camera.'
    : 'Use this format the next time this camera starts.'], trigger,
  live ? 'Restart with this format' : 'Save format', async () => {
    if (!field.value || field.value === baseline) return;
    if (live && !current?.revision) throw new Error('The current format is unknown. Review it again.');
    await api('panel/format', { camera: id, choice: field.value, ...(live ? { previous: current.revision } : {}) });
    say(nameOf(id) + (live ? ' is restarting with the new format.' : ' format saved.'));
    await refresh();
  });
  const apply = $('decision-body').querySelector('.primary');
  const update = () => { apply.disabled = !field.value || field.value === baseline; };
  field.onchange = update; update();
}
function profileStrip(id) {
  const state = stateOf(id), active = profileOf(state?.digest);
  const options = catalog.profiles.filter(profile => profile.ready);
  const selected = profileChoices.get(id);
  const select = el('select', { 'aria-label': 'Tested profile for ' + nameOf(id), disabled: analysisBusy() || !options.length },
    new Option(options.length ? 'Choose a tested profile' : 'No tested profiles', ''),
    ...options.map(profile => new Option(profileLabel(profile), profile.digest)));
  select.value = options.some(profile => profile.digest === selected) ? selected : '';
  const run = el('button', { type: 'button', class: 'primary', text: 'Review & run',
    onclick: (event) => reviewAnalysis(id, 'apply', select.value, event.currentTarget) });
  const update = () => { run.disabled = !!analysisBusy() || !select.value || select.value === state?.digest; };
  select.onchange = () => { profileChoices.set(id, select.value); update(); };
  update();
  const stateLabel = state?.state === 'starting' ? 'Starting' : state?.state === 'running' ? 'Running'
    : state?.fault || state?.state === 'faulted' ? 'Analysis fault' : 'Selected';
  const label = state?.digest ? stateLabel + ' · ' + (active ? profileLabel(active) : state.digest.slice(0, 12))
    : state?.fault ? 'Analysis fault' : 'No analysis running';
  return el('section', { class: 'tile-analysis' },
    el('div', { class: 'tile-analysis-head' }, el('h3', { text: 'Analysis on this camera' }),
      el('small', { class: state?.fault ? 'warning' : state?.state === 'running' ? 'signal live' : 'meta', text: label })),
    state?.fault && el('p', { class: 'warning', text: state.fault }),
    el('div', { class: 'tile-analysis-actions' }, selectControl(select), run,
      state?.digest && el('button', { type: 'button', text: 'Stop', disabled: !!analysisBusy(),
        onclick: (event) => reviewAnalysis(id, 'stop', undefined, event.currentTarget) })));
}
async function reviewAnalysis(camera, action, digest, trigger) {
  let reviewed;
  if (!await act(async () => { reviewed = await api('panel/analysis/review', { camera, action, digest }); })) return;
  const row = stateOf(camera), where = row ? cameraName(row.name) : nameOf(camera);
  const target = profileOf(reviewed.digest), previous = profileOf(reviewed.activeDigest);
  const label = target ? profileLabel(target) : reviewed.digest?.slice(0, 12);
  const title = (action === 'stop' ? 'Stop analysis on ' : 'Run on ') + where + '?';
  decision(title, [label || 'Analysis', action === 'apply' && reviewed.activeDigest && reviewed.activeDigest !== reviewed.digest
    ? 'Replaces ' + (previous ? profileLabel(previous) : 'the current analysis') + ' on this camera.' : 'Applies to this camera.'],
    trigger, action === 'stop' ? 'Stop analysis' : 'Run analysis', () => finishReview(reviewed));
}
async function finishReview(review) {
  await api('execute', { id: review.id });
  say('Applying the reviewed change…');
  await refresh();
}

function inspectProfile(profile, trigger) {
  const report = profile.report;
  const test = profile.ready ? 'Passed a device test' + (report?.frames ? ' on ' + report.frames + ' sample frames.' : '.')
    : report?.error || 'This version needs a successful test for the current device runtime.';
  const camera = report?.camera && stateOf(report.camera);
  const lines = [test, 'Package ' + profile.digest];
  if (profile.description) lines.unshift(profile.description);
  if (camera) lines.push('Tested on ' + cameraName(camera.name) + '.');
  if (!profile.editable) lines.push('Open the source project for this version to edit it.');
  decision(profileLabel(profile), lines, trigger);
  if (profile.editable) $('decision-body').querySelector('.actions').append(el('button', {
    type: 'button', class: 'primary', text: 'Edit with the Agent', onclick: () => {
      decisionFocus = undefined;
      $('decision').close();
      openDraft('Revise the FrameLab analysis ' + profile.name + (profile.version ? ' v' + profile.version : '') +
        ' (package ' + profile.digest + '). Describe the change here.', profile);
    },
  }));
}
async function removeProfile(profile, trigger) {
  let reviewed;
  if (!await act(async () => { reviewed = await api('cleanup/review', { digests: [profile.digest] }); })) return;
  const users = onCameras(profile.digest).map(camera => cameraName(camera.name));
  const blocked = reviewed.plan.blocked;
  const reasons = [...new Set(blocked.flatMap(row => row.reasons || []))].map(reason => {
    if (reason === 'previous') return 'This version is retained for rollback.';
    if (reason === 'active') return 'This version is assigned to ' + (users.join(', ') || 'a camera') + '.';
    return String(reason).replaceAll('_', ' ');
  });
  if (!reasons.length) reasons.push(blocked.length ? 'The device has protected this version.' : 'Delete this saved version from the device?');
  const cameras = reviewed.plan.rollback_references?.length;
  if (!blocked.length && cameras) {
    reasons.push('After deletion, ' + cameras + (cameras === 1 ? ' camera' : ' cameras') + ' can no longer roll back to this version.');
  }
  decision(blocked.length ? 'This profile is protected' : 'Delete ' + profileNumber(profile) + '?',
    [profileLabel(profile), ...reasons], trigger, 'Delete profile', blocked.length ? undefined : () => finishReview(reviewed), true);
}
const expandedPrompts = new Set();
function versionPrompt(profile) {
  const id = 'submitted-' + profile.digest, captured = profile.sourcePrompt;
  const origins = { claude: 'Claude', bridge: 'bridge session', agent_tool: 'agent tool input' };
  const shown = expandedPrompts.has(profile.digest);
  const body = el('div', { id, class: 'version-prompt', hidden: !shown },
    ...(captured ? [el('small', { class: 'meta', text: 'Submitted prompt · captured by ' + origins[captured.origin] }),
      el('pre', { text: captured.text }),
      el('button', { type: 'button', text: 'Use as new draft', onclick: () => openDraft(FrameLabStarters.draftFromSubmission(captured.text)) })]
      : [el('p', { text: 'No prompt recorded for this version.' })]));
  const trigger = el('button', { type: 'button', text: 'Prompt', 'aria-controls': id, 'aria-expanded': String(shown),
    onclick: () => {
      body.hidden = !body.hidden; trigger.setAttribute('aria-expanded', String(!body.hidden));
      if (body.hidden) expandedPrompts.delete(profile.digest); else expandedPrompts.add(profile.digest);
    } });
  return { trigger, body };
}
function renderProfiles() {
  $('profiles-note').textContent = catalog.error || (catalog.busy ? catalog.operation?.message || 'Device operation in progress.'
    : catalog.profiles.length ? '' : 'No saved analyses are available.');
  const key = JSON.stringify([catalog.profiles, catalog.cameras, analysisBusy()]);
  const list = keyed('profiles-list', key, () => {
    const rows = catalog.profiles.map(profile => {
      const cameras = onCameras(profile.digest);
      const prompt = versionPrompt(profile);
      const buttons = el('div', { class: 'profile-actions' }, prompt.trigger,
        el('button', { type: 'button', text: 'Check', onclick: (event) => inspectProfile(profile, event.currentTarget) }),
        el('button', { type: 'button', text: 'Delete', disabled: !!analysisBusy(), onclick: (event) => removeProfile(profile, event.currentTarget) }));
      return el('article', { class: 'profile-row' }, el('strong', { class: 'profile-number', text: profileNumber(profile) }),
        el('div', {}, el('h3', { text: profile.name }), profile.version && el('small', { class: 'meta', text: 'v' + profile.version })),
        el('small', { class: profile.ready ? 'signal live' : 'meta', text: profile.ready ? 'Ready' : 'Needs a test' }),
        el('small', { class: 'meta', text: cameras.length
          ? cameras.map(camera => cameraName(camera.name) + (camera.state === 'running' ? ' · Running' : ' · Assigned')).join(' / ')
          : 'Not running' }), buttons, prompt.body);
    });
    const disconnected = catalog.cameras.filter(camera => !camera.discovered && camera.digest).map(camera => el('div', { class: 'profile-row disconnected' },
      el('p', { class: 'warning', text: 'Analysis assigned to disconnected camera ' + cameraName(camera.name) }),
      el('button', { type: 'button', text: 'Review stop', disabled: !!analysisBusy(),
        onclick: (event) => reviewAnalysis(camera.id, 'stop', undefined, event.currentTarget) })));
    return el('div', {}, ...rows, ...disconnected);
  });
  setChildren($('profiles-list'), [list]);
}

function render() {
  FrameLabRegions.updateAvailability();
  for (const id of zoomedCameras) if (!usableCrop(cameraOf(id), freshFrame(id))) zoomedCameras.delete(id);
  document.body.dataset.view = view;
  for (const button of document.querySelectorAll?.('[data-view-button]') ?? [])
    button.setAttribute('aria-pressed', String(button.dataset.viewButton === view));
  const count = occupied().length, focused = view === 'grid' && focusedSlot !== null;
  $('title').textContent = view === 'profiles' ? 'Analysis Profiles' : 'Camera Grid';
  $('grid-view').hidden = view !== 'grid';
  $('profiles-view').hidden = view !== 'profiles';
  const health = $('health');
  health.textContent = expired ? 'Link expired' : offline ? 'Offline' : !status ? 'Connecting…'
    : status.discoveryError ? 'Camera discovery unavailable' : `${status.cameras?.length || 0} camera${status.cameras?.length === 1 ? '' : 's'} detected`;
  health.dataset.tone = expired || offline ? 'error' : status?.discoveryError ? 'warning' : status ? 'success' : 'subtle';
  renderAnalysisPicker();
  const readiness = $('device-readiness');
  if (readiness) {
    readiness.textContent = status?.readiness?.warning || '';
    readiness.hidden = !readiness.textContent;
  }
  $('error').textContent = expired ? offline : notice || offline || status?.operation?.state === 'failed' && status.operation.message || '';

  // The compact Add sits in the toolbar only when one camera expands to fill the grid.
  const vacant = slots.indexOf(null);
  const compactAdd = view === 'grid' && count === 1 && slotsReady;
  setChildren($('add-preview'), compactAdd ? [keyed('add', JSON.stringify([vacant, menuSlot === vacant, acting]),
    () => el('span', { class: 'add-wrap' }, cameraTrigger(vacant, true), el('div', { class: 'menu-host', id: 'menu-host-' + vacant })))] : []);

  const shown = !slotsReady || view !== 'grid' ? [] : focused ? [focusedSlot] : count === 1 ? occupied() : [0, 1];
  $('tiles').className = 'tile-grid' + (shown.length === 1 ? ' single' : '');
  $('tiles').hidden = !shown.length;
  setChildren($('tiles'), shown.map(tile));
  if (view === 'profiles') renderProfiles();
  renderMenu();
}

const templates = FrameLabTemplates.create({ api, openDraft, markSaved: text => { draftBaseline = text; } });

// --- Wiring --------------------------------------------------------------------------------------
for (const button of document.querySelectorAll?.('[data-view-button]') ?? []) button.onclick = () => setView(button.dataset.viewButton);
$('analysis-camera').onchange = () => chooseAnalysisCamera($('analysis-camera').value);
$('new-prompt').onclick = () => openDraft('');
$('prompt-text').oninput = () => { clearCopy(); renderPrompt(); };
$('prompt-copy').onclick = copyPrompt;
$('decision').addEventListener('close', () => { decisionFocus?.focus(); decisionFocus = undefined; });

document.addEventListener('keydown', (event) => {
  if ($('decision').open || $('template-dialog').open || $('region-editor').open) return;
  if (menuSlot !== null) {
    const items = Array.from(menuItems());
    if (event.key === 'Escape') { event.preventDefault(); const slot = menuSlot; closeMenu(); render(); $('trigger-' + slot)?.focus?.(); return; }
    const at = items.indexOf(document.activeElement);
    if (at !== -1 && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }
    return;
  }
  if (event.key === 'Escape' && view === 'grid' && focusedSlot !== null) { event.preventDefault(); focusSlot(null); }
});
document.addEventListener('click', (event) => {
  if (menuSlot === null) return;
  if (event.target?.closest?.('.camera-menu, .camera-trigger')) return;
  closeMenu(); render();
});
// Hide and navigation can arrive back to back. release() retires a held viewer only once.
document.addEventListener('visibilitychange', () => {
  pageVisible = !document.hidden;
  if (!pageVisible) { haltFrames(); clearTimeout(statusTimer); statusEpoch++; release(true); return; }
  if (!stopped) { statusLoop(); frameLoop(); }
});
// Leaving the page: release this viewer immediately (best effort) and stop every timer.
addEventListener('pagehide', () => { stopped = true; clearTimeout(examplesTimer); haltFrames(); clearTimeout(statusTimer); statusEpoch++; release(true); });
addEventListener('pageshow', (event) => { if (event.persisted && !expired) { stopped = false; pageVisible = !document.hidden; statusLoop(); frameLoop(); } });

function start() {
  render(); loadExamples(); statusLoop();
  if (location.search && new URLSearchParams(location.search).get('templates') === '1') { setView('profiles'); void templates.manage(); }
  else templates.load().catch(e => { $('template-status').textContent = e.message || 'Unable to load saved templates.'; });
}
start();
