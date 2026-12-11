// Native two-slot camera grid for the FrameLab pane.
// Model (createNativeGrid) talks to the loopback panel/* endpoints; view (renderNativeGrid)
// builds the pane from host primitives. The view never fetches frames itself: the host calls
// grid.frames(api) only while the pane is visible on desktop, and grid.release(api) when it is not.

const SLOT_COUNT = 2;
const EMPTY = '__empty__';
const FRESH_MS = 5000;
const SVG_LIMIT = 131072; // existing desktop Svg source limit
const SELECT_LIMIT = 64;

// Capture states from the device API: 'available' is idle; 'active'/'live' run; others cannot change format.
export const isIdle = (cap) => cap?.state === 'available';
export const isRunning = (cap) => cap?.state === 'active' || cap?.state === 'live';
const STATE_LABEL = { available: 'Idle', active: 'Starting', live: 'Live', waiting: 'Waiting for camera', fault: 'Fault', unavailable: 'Unavailable' };
export const stateLabel = (cap) => (cap && STATE_LABEL[cap.state]) || 'State unknown';

// Why a format change cannot be drafted/confirmed right now, or '' when allowed.
export function formatBlock(cap, revision) {
  if (!cap) return 'That camera is no longer detected.';
  if (isIdle(cap)) return revision === undefined ? '' : 'The camera state changed. Review the choice again.';
  if (isRunning(cap)) {
    if (cap.recording !== false) return cap.recording ? 'Recording is on. Stop recording to change the format.' : 'Recording status is unknown. Try again shortly.';
    if (!cap.current?.revision) return 'Wait for the camera format to be read before changing it.';
    if (revision !== undefined && cap.current.revision !== revision) return 'The camera format changed. Review the choice again.';
    return '';
  }
  return cap.state === 'waiting' ? 'Wait for the camera to be ready before changing the format.' : 'The camera cannot change format right now.';
}

const cameraLabel = (c) => (c && (c.name || c.id)) || 'Camera';
const errorText = (error) => (error && error.message) || String(error || 'Unknown error');

// A bridge frame is { camera, kind, width, height, jpeg (base64), receivedAt (ms), sequence }.
// Same checks as the browser view, plus finite positive size/time so nothing odd reaches Svg.
const positive = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
export const validFrame = (f, id) => !!f && typeof f === 'object' && f.camera === id
  && typeof f.jpeg === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(f.jpeg)
  && positive(f.width) && positive(f.height) && positive(f.receivedAt);

// Two positions, ids or null, never the same camera twice.
function normalizeSlots(slots) {
  const out = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const id = Array.isArray(slots) && typeof slots[i] === 'string' && slots[i] ? slots[i] : null;
    out.push(id && !out.includes(id) ? id : null);
  }
  return out;
}

class NativeGrid {
  constructor(viewer) {
    this.viewer = viewer;
    this.status = undefined;      // last successful panel/status
    this.initialized = false;     // slots taken from a successful discovery
    this.slots = [null, null];
    this.focus = null;            // slot index in focus, or null for grid
    this.formatCamera = null;    // camera whose format picker is expanded
    this.frameMap = new Map();    // camera id -> frame
    this.areaZoom = new Set();    // camera IDs zoomed in this pane only
    this.regionStatusReady = false;
    this.seq = 0;                 // monotonically increasing per viewer request
    this.appliedSeq = 0;
    this.generation = 0;          // bumps on release/slot change; stale frame replies are dropped
    this.demanding = false;       // host has asked for frames and not released since
    this.error = '';
    this.notice = '';
    this.working = '';            // label of the serialized action in flight
    this.queue = Promise.resolve();
    this.drafts = new Map();      // camera id -> { choice, revision, label } pending format reviews
    this.formatErrors = new Map();
    this.pickerPages = new Map();
  }

  // ---- status -----------------------------------------------------------
  camera(id) { return id && this.status?.cameras?.find((c) => c.id === id); }
  get cameras() { return this.status?.cameras || []; }
  get busy() { return !!this.working || !!this.status?.busy; }

  async refresh(api) {
    let s;
    try { s = await api('panel/status'); }
    catch (error) {
      this.regionStatusReady = false; this.areaZoom.clear();
      this.error = 'Could not read camera status: ' + errorText(error); return this;
    }
    if (!s || !Array.isArray(s.cameras)) {
      this.regionStatusReady = false; this.areaZoom.clear();
      this.error = 'Camera status was not understood.'; return this;
    }
    this.status = s;
    this.regionStatusReady = !s.discoveryError;
    for (const id of this.areaZoom) {
      const camera = this.camera(id);
      if (!camera?.region || camera.regionNeedsReview || s.discoveryError) this.areaZoom.delete(id);
    }
    if (!s.discoveryError) {
      // Seed slots once per viewer, and only from a successful discovery.
      // Later refreshes never adopt another viewer's slots.
      if (!this.initialized) {
        this.setSlots(normalizeSlots(s.slots));
        this.initialized = true;
      }
      if (this.error.startsWith('Could not read camera status')) this.error = '';
    }
    // Drop format drafts that no longer match the camera: an idle draft only while idle,
    // an active-reviewed draft only while that same revision is still running.
    for (const [id, d] of this.drafts) {
      const cap = this.camera(id)?.capture;
      const stale = !cap || (d.idle ? !isIdle(cap) : !!formatBlock(cap, d.revision));
      if (stale) {
        this.drafts.delete(id);
        this.formatErrors.set(id, 'The camera format changed. Review the choice again.');
      }
    }
    return this;
  }

  setSlots(next) {
    const removed = this.slots.filter((id) => id && !next.includes(id));
    this.slots = normalizeSlots(next);
    this.pickerPages.clear();
    for (const id of removed) { this.frameMap.delete(id); this.areaZoom.delete(id); }
    this.generation++;
    if (this.focus !== null && !this.slots[this.focus]) this.focus = null;
  }

  assigned() { return this.slots.filter(Boolean); }
  visible() {
    if (this.focus !== null && this.slots[this.focus]) return [this.slots[this.focus]];
    return this.assigned();
  }

  // ---- frames -----------------------------------------------------------
  async frames(api) {
    this.demanding = true;
    const seq = ++this.seq, gen = this.generation;
    const slots = this.slots.slice(), visible = this.visible();
    let reply;
    try { reply = await api('panel/frames', { viewer: this.viewer, seq, slots, visible, nativeThumbnail: true }); }
    catch (error) { if (gen === this.generation) this.notice = 'Live video paused: ' + errorText(error); return this; }
    // Ignore replies that arrive after release, a slot change, or a newer request.
    if (gen !== this.generation || seq < this.appliedSeq || !this.demanding) return this;
    this.appliedSeq = seq;
    if (this.notice.startsWith('Live video paused')) this.notice = '';
    const frames = reply?.frames || {};
    const visibleNow = this.visible();
    for (const id of Object.keys(frames)) {
      if (!this.slots.includes(id)) continue;
      const f = frames[id];
      if (f === null) { this.frameMap.delete(id); this.areaZoom.delete(id); continue; }
      // An invalid, misattributed, hidden or older frame is ignored; the latest good one stays
      // until it goes stale (FRESH_MS).
      if (!visibleNow.includes(id) || !validFrame(f, id)) continue;
      const old = this.frameMap.get(id);
      if (old && f.receivedAt <= old.receivedAt) continue;
      if (old && f.receivedAt - old.receivedAt >= FRESH_MS) this.areaZoom.delete(id);
      this.frameMap.set(id, f);
    }
    for (const id of [...this.frameMap.keys()]) if (!this.slots.includes(id)) this.frameMap.delete(id);
    return this;
  }

  async release(api) {
    if (!this.demanding) return this;
    this.demanding = false;
    this.generation++;            // any in-flight frames reply is now stale
    this.frameMap.clear();
    this.areaZoom.clear();
    const seq = ++this.seq;
    try { await api('panel/release', { viewer: this.viewer, seq }); }
    catch (error) { this.notice = 'Could not release live video: ' + errorText(error); }
    return this;
  }

  // ---- serialized actions ----------------------------------------------
  serial(label, fn) {
    const run = async () => {
      this.working = label;
      try { await fn(); }
      catch (error) { this.error = errorText(error); }
      finally { this.working = ''; }
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  // Put `camera` (or nothing) into `slot`. Moving a camera already shown in the other slot swaps.
  assign(api, slot, camera, redraw = () => {}) {
    return this.serial(camera ? 'Starting camera…' : 'Clearing…', async () => {
      const old = this.slots.slice();
      const next = old.slice();
      const id = camera && camera !== EMPTY ? camera : null;
      if (id) {
        const other = next.indexOf(id);
        if (other === slot) return;
        if (other >= 0) next[other] = next[slot];   // swap / move
        next[slot] = id;
      } else next[slot] = null;
      const slots = normalizeSlots(next);
      this.error = '';
      redraw();
      // Explicitly start an idle eligible camera (or reuse a running one) before saving.
      if (id && !old.includes(id)) {
        const cam = this.camera(id);
        if (!cam) throw new Error('That camera is no longer detected.');
        const st = cam.capture?.state;
        if (st === 'fault' || st === 'unavailable') { this.error = `${cameraLabel(cam)} is ${stateLabel(cam.capture).toLowerCase()}. Layout not changed.`; return; }
        if (st === 'available') try { await api('panel/select', { camera: id }); }
        catch (error) { this.error = `Could not start ${cameraLabel(cam)}: ${errorText(error)}. Layout not changed.`; return; }
      }
      let saved;
      try { saved = await api('panel/slots', { slots }); }
      catch (error) { this.error = 'Could not save the camera layout: ' + errorText(error) + '. Layout not changed.'; return; }
      this.setSlots(Array.isArray(saved?.slots) ? saved.slots : slots);
      if (this.focus !== null && !this.slots[this.focus]) this.focus = null;
      // Release-on-replace: re-announce demand so replaced cameras stop, but only if the host
      // already wants frames (desktop, visible). Never create demand from the terminal.
      if (this.demanding) await this.frames(api);
      await this.refresh(api);
    }).finally(redraw);
  }

  // ---- capture format review -------------------------------------------
  draftFormat(id, choiceId) {
    if (this.busy) return;   // reject while an action is pending
    const cam = this.camera(id), cap = cam?.capture;
    this.formatErrors.delete(id);
    if (!cap) return;
    const choice = cap.choices?.find((c) => c.id === choiceId);
    if (!choice) { this.drafts.delete(id); return; }
    const block = formatBlock(cap);
    if (block) { this.formatErrors.set(id, block); return; }
    const idle = isIdle(cap);
    this.drafts.set(id, { choice: choice.id, label: choice.label, idle, revision: idle ? undefined : cap.current.revision, from: cap.current?.label });
  }

  confirmFormat(api, id, redraw = () => {}) {
    return this.serial('Changing format…', async () => {
      const d = this.drafts.get(id);
      if (!d) return;
      const cap = this.camera(id)?.capture;
      if (!cap) { this.formatErrors.set(id, 'That camera is no longer detected.'); return; }
      const block = d.idle ? (isIdle(cap) ? '' : 'The camera state changed. Review the choice again.') : formatBlock(cap, d.revision);
      if (block) { this.drafts.delete(id); this.formatErrors.set(id, block); return; }
      const body = { camera: id, choice: d.choice };
      if (!d.idle) body.previous = d.revision;
      try { await api('panel/format', body); }
      catch (error) { this.formatErrors.set(id, 'Format not changed: ' + errorText(error)); return; }
      this.drafts.delete(id);
      this.formatErrors.delete(id);
      this.frameMap.delete(id); // old-size frames are no longer representative
      this.areaZoom.delete(id);
      await this.refresh(api);
    }).finally(redraw);
  }
}

// Escape: leave focus view back to the grid. Returns true when consumed.
export function escapeGrid(grid, redraw = () => {}) {
  if (grid.focus === null) return false;
  grid.focus = null; redraw(); return true;
}

export function createNativeGrid(viewer) { return new NativeGrid(viewer); }

// ---- view -----------------------------------------------------------------
function captureLine(cap) {
  if (!cap) return 'State unknown';
  return [stateLabel(cap), cap.recording && 'Recording', cap.current?.label].filter(Boolean).join(' · ');
}

// Desktop rejects a whole render if any Select exceeds 64 options. Keep browsing
// separate from choosing a value: moving to a resolution or page is a local UI action.
export function boundedSelect(ctx, pages, props, groups) {
  const { options, key, value, label } = props;
  if (options.length <= SELECT_LIMIT) return ctx.Select(props);

  const grouped = new Map();
  for (const option of options) {
    const group = groups?.get(option.value) || '';
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(option);
  }
  const sections = [];
  const pageSize = SELECT_LIMIT - 1; // leave room for a prompt when the active choice is on another page
  for (const [group, members] of grouped) {
    for (let start = 0; start < members.length; start += pageSize) {
      const choices = members.slice(start, start + pageSize);
      const range = (start + 1) + '–' + (start + choices.length) + ' of ' + members.length;
      const name = group && members.length <= pageSize ? group : [group, range].filter(Boolean).join(' · ');
      sections.push({ id: choices[0].value, name, choices });
    }
  }
  const current = sections.find(section => section.id === pages.get(key))
    || sections.find(section => section.choices.some(choice => choice.value === value))
    || sections[0];
  const changePage = id => { pages.set(key, id); ctx.redraw(); };
  let navigation;
  if (sections.length <= SELECT_LIMIT) {
    navigation = ctx.Select({ key: key + '-group', label: groups ? 'Resolution / range' : 'Range',
      value: current.id, options: sections.map(section => ({ value: section.id, label: section.name })), onSelect: changePage });
  } else {
    const index = sections.indexOf(current);
    navigation = ctx.row([
      index > 0 && ctx.Button({ key: key + '-prev', label: 'Previous', onPress: () => changePage(sections[index - 1].id) }),
      ctx.text(current.name + ' (' + (index + 1) + '/' + sections.length + ')'),
      index + 1 < sections.length && ctx.Button({ key: key + '-next', label: 'Next', onPress: () => changePage(sections[index + 1].id) }),
    ].filter(Boolean));
  }
  let choices = current.choices, selected = value;
  if (!choices.some(option => option.value === value)) {
    selected = '__framelab_choose__';
    while (choices.some(option => option.value === selected)) selected += '_';
    choices = [{ value: selected, label: 'Choose ' + (label || 'option').toLowerCase() }, ...choices];
  }
  const picker = ctx.Select({ ...props, options: choices, value: selected, onSelect: (choice, event) => {
    if (current.choices.some(option => option.value === choice)) return props.onSelect(choice, event);
  } });
  return ctx.column([navigation, picker], 1);
}

// Thumbnail and overlay share full-image coordinates; the SVG viewport alone selects the crop.
function previewArea(camera, frame) {
  const region = camera?.region;
  if (!region || camera.regionNeedsReview || !Array.isArray(frame.source) || !Array.isArray(region.source)) return;
  const [sw, sh] = region.source, [fw, fh] = frame.source;
  if (![sw, sh, fw, fh].every(positive) || sw * fh !== sh * fw) return;
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  const point = p => Array.isArray(p) && p.length === 2 && p.every(unit);
  const style = 'fill="none" stroke="#68eabd" stroke-width="2" vector-effect="non-scaling-stroke"';
  let left, top, right, bottom, outline;
  if (region.kind === 'circle' && point(region.center) && unit(region.radiusX) && unit(region.radiusY)) {
    const [x,y] = region.center;
    left = Math.max(0,x-region.radiusX); right = Math.min(1,x+region.radiusX);
    top = Math.max(0,y-region.radiusY); bottom = Math.min(1,y+region.radiusY);
    outline = `<ellipse cx="${x * frame.width}" cy="${y * frame.height}" rx="${region.radiusX * frame.width}" ry="${region.radiusY * frame.height}" ${style}/>`;
  } else if (region.kind === 'polygon' && Array.isArray(region.points) && region.points.length >= 3 &&
      region.points.length <= 64 && region.points.every(point)) {
    const xs = region.points.map(p => p[0]), ys = region.points.map(p => p[1]);
    left = Math.min(...xs); right = Math.max(...xs); top = Math.min(...ys); bottom = Math.max(...ys);
    const points = region.points.map(([x, y]) => `${(x * frame.width).toFixed(2)},${(y * frame.height).toFixed(2)}`).join(' ');
    outline = `<polygon points="${points}" ${style}/>`;
  } else return;
  if (right <= left || bottom <= top) return;
  return { outline, x: left * frame.width, y: top * frame.height, width: right * frame.width - left * frame.width,
    height: bottom * frame.height - top * frame.height };
}

function preview(grid, ctx, id, slot, sideBySide, focused) {
  const { text, Svg, strip } = ctx;
  if (ctx.surface !== 'desktop' || !Svg) return {};
  const frame = grid.frameMap.get(id);
  if (!validFrame(frame, id) || Date.now() - frame.receivedAt >= FRESH_MS) {
    grid.areaZoom.delete(id);
    return { stage: strip([text(grid.demanding ? 'Waiting for video…' : 'Video paused', { size: 'footnote', dimColor: true })]) };
  }
  const width = Math.max(80, Math.min(640, Math.floor(((ctx.bodyColumns ?? 72) * 8 - 32) / (sideBySide ? 2 : 1))));
  const height = Math.round(width * (focused ? 0.66 : 0.5625));
  const area = grid.regionStatusReady && previewArea(grid.camera(id), frame);
  if (!area) grid.areaZoom.delete(id);
  const cropped = area && grid.areaZoom.has(id);
  const viewBox = cropped ? [area.x, area.y, area.width, area.height] : [0, 0, frame.width, frame.height];
  const image = `<image href="data:image/jpeg;base64,${frame.jpeg}" width="${frame.width}" height="${frame.height}" preserveAspectRatio="xMidYMid meet"/>${area?.outline || ''}`;
  // A letterboxed SVG viewBox can paint into its margins. Clip there too so only the AOI is visible.
  const content = cropped ? `<defs><clipPath id="area-${slot}"><rect x="${area.x}" y="${area.y}" width="${area.width}" height="${area.height}"/></clipPath></defs><g clip-path="url(#area-${slot})">${image}</g>` : image;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox.join(' ')}" preserveAspectRatio="xMidYMid meet">${content}</svg>`;
  if (svg.length > SVG_LIMIT) {
    grid.areaZoom.delete(id);
    return { stage: strip([text('Open the camera workspace to see the full preview.', { wrap: 'wrap', size: 'footnote' })]) };
  }
  const stage = strip([Svg({ key: 'panel-preview-' + slot, source: svg, alt: `Live video from ${cameraLabel(grid.camera(id))}`,
    width, height })], 'stage', { padding: 0, alignItems: 'center' });
  const toggle = area && ctx.Button({ key: 'panel-area-zoom-' + slot, label: cropped ? 'Full frame' : 'Zoom to area', onPress: () => {
    if (grid.slots[slot] !== id) return;
    if (cropped) grid.areaZoom.delete(id); else grid.areaZoom.add(id);
    ctx.redraw();
  } });
  return { stage, toggle };
}

function formatControls(grid, ctx, id, slot) {
  const { text, row, Button, card } = ctx;
  const cap = grid.camera(id)?.capture;
  if (!cap) return undefined;
  const draft = grid.drafts.get(id), problem = grid.formatErrors.get(id);
  const redraw = ctx.redraw;
  const parts = [];
  const locked = !draft && formatBlock(cap);
  if (locked) parts.push(text(locked, { size: 'footnote', dimColor: true, wrap: 'wrap' }));
  else if (!cap.choices?.length) parts.push(text('No camera formats reported.', { size: 'footnote', dimColor: true }));
  else if (!draft && !grid.busy) {
    const current = cap.choices.find((c) => c.label === cap.current?.label)?.id || cap.savedChoice || cap.choices[0].id;
    parts.push(boundedSelect(ctx, grid.pickerPages, { key: 'panel-format-' + slot, label: 'Format', value: current,
      options: cap.choices.map((c) => ({ value: c.id, label: c.label || [c.size, c.mode].filter(Boolean).join(' ') })),
      onSelect: (choice) => { if (choice !== current) grid.draftFormat(id, choice); redraw(); } },
      new Map(cap.choices.map(choice => [choice.id, choice.size]))));
  }
  if (draft) {
    parts.push(card([
      text(`Change format to ${draft.label}?`, { weight: 'semibold', wrap: 'wrap' }),
      text(`${draft.from ? 'Now ' + draft.from + '. ' : ''}${isIdle(cap) ? 'Applies when the camera starts.' : 'Live video restarts with the new format.'}`, { wrap: 'wrap' }),
      !grid.busy && row([
        Button({ key: 'panel-format-confirm-' + slot, label: 'Change format', variant: 'primary', onPress: () => grid.confirmFormat(ctx.api, id, redraw) }),
        Button({ key: 'panel-format-cancel-' + slot, label: 'Cancel', onPress: () => { grid.drafts.delete(id); redraw(); } })]),
    ], 'suggestion'));
  }
  if (problem) parts.push(text(problem, { color: 'warning', wrap: 'wrap' }));
  return ctx.column(parts, 1);
}

function slotCard(grid, ctx, slot, sideBySide, focused = false) {
  const { text, row, Button, card, strip, selection } = ctx;
  const id = grid.slots[slot], cam = grid.camera(id), redraw = ctx.redraw;
  const otherSlot = grid.slots[1 - slot];
  const options = [{ value: EMPTY, label: 'Choose camera' }].concat(grid.cameras.map(c => ({
    value: c.id, label: cameraLabel(c) + (c.id === otherSlot ? ' · swap' : ''),
  })));
  const chooser = !grid.working && grid.cameras.length > 0 && boundedSelect(ctx, grid.pickerPages, {
    key: 'panel-camera-' + slot, label: 'Preview ' + (slot + 1), value: id || EMPTY, options,
    onSelect: async (value) => {
      if (grid.formatCamera === id) grid.formatCamera = null;
      await grid.assign(ctx.api, slot, value === EMPTY ? null : value, redraw);
    },
  });
  if (!id) return card([chooser || text(grid.working || 'No cameras detected.', { dimColor: true, size: 'footnote' })]);

  const formatExpanded = grid.formatCamera === id;
  const capture = cam?.capture;
  const live = stateLabel(capture);
  const video = preview(grid, ctx, id, slot, sideBySide, focused);
  return strip([
    strip([row([
      chooser || text(cam ? cameraLabel(cam) : 'Disconnected camera', { weight: 'semibold', wrap: 'wrap' }),
      text(cam ? live : 'Not detected', { size: 'footnote', color: live === 'Live' ? 'success' : cam ? 'muted' : 'warning' }),
      capture?.recording && text('Recording', { color: 'error', size: 'footnote' }),
      cam && grid.status?.analysisCamera === id && selection('Camera for Agent prompt'),
    ])]),
    video.stage,
    strip([
      row([
        text(capture?.current?.label || captureLine(capture), { color: 'muted', size: 'footnote', wrap: 'wrap' }),
        cam && 'region' in cam && isRunning(capture) && ctx.regionLink(cam, slot),
        video.toggle,
        cam && Button({ key: 'panel-open-format-' + slot, label: formatExpanded ? 'Close format picker' : 'Format',
          onPress: () => { grid.formatCamera = formatExpanded ? null : id; redraw(); } }),
        !grid.working && grid.focus === null && grid.assigned().length > 1 && Button({
          key: 'panel-focus-' + slot, label: 'Focus', onPress: () => { grid.focus = slot; redraw(); } }),
        !grid.working && Button({ key: 'panel-close-' + slot, label: 'Close preview', onPress: () => {
          if (grid.formatCamera === id) grid.formatCamera = null;
          return grid.assign(ctx.api, slot, null, redraw);
        } }),
      ]),
      cam && formatExpanded && formatControls(grid, ctx, id, slot),
      cam?.regionNeedsReview && text('Camera format changed. Review the area in the camera workspace.', { color: 'warning', size: 'footnote', wrap: 'wrap' }),
    ]),
    cam && ctx.analysisTile?.(id),
  ], 'shell', { padding: 0, gap: 0, borderStyle: 'single' });
}

export function renderNativeGrid(grid, ctx) {
  const { pane, row, column, columns, text, Button } = ctx;
  const redraw = ctx.redraw;
  const s = grid.status;
  const total = grid.assigned().length;
  const activity = grid.working || (s?.busy ? 'Busy…' : '');
  const problems = [
    activity && text(activity, { color: 'warning', size: 'footnote' }),
    s?.readiness?.warning && text(s.readiness.warning, { color: 'warning', wrap: 'wrap', size: 'footnote' }),
    s?.discoveryError && text('Camera discovery failed: ' + s.discoveryError, { color: 'error', wrap: 'wrap' }),
    grid.error && text(grid.error, { color: 'error', wrap: 'wrap' }),
    grid.notice && text(grid.notice, { color: 'warning', wrap: 'wrap' }),
  ];
  if (!s) {
    return pane([ctx.navigation, ...problems, !grid.error && text('Connecting…', { dimColor: true }),
      row([Button({ key: 'panel-refresh', label: 'Reconnect', onPress: async () => { await grid.refresh(ctx.api); redraw(); } })])].filter(Boolean));
  }

  let body;
  if (grid.focus !== null && grid.slots[grid.focus]) {
    const other = 1 - grid.focus;
    body = column([
      slotCard(grid, ctx, grid.focus, false, true),
      row([
        Button({ key: 'panel-back-grid', label: 'Back to grid', onPress: () => { grid.focus = null; redraw(); } }),
        grid.slots[other] && Button({ key: 'panel-view-other', label: 'View other', onPress: () => { grid.focus = other; redraw(); } }),
      ]),
    ], 1);
  } else {
    if (grid.focus !== null) grid.focus = null;
    const sideBySide = total === SLOT_COUNT && ctx.wide;
    const cards = [0, 1].map(slot => slotCard(grid, ctx, slot, sideBySide));
    body = sideBySide ? columns(cards) : column(cards, 'sm');
  }

  return pane([ctx.navigation, ...problems, ...(ctx.analysisStatus || []), body,
    ctx.analysisPrompt?.(),
  ].filter(Boolean));
}
