import { KONTEX_MARK } from './brand.js';
import { createNativeGrid, renderNativeGrid, boundedSelect } from './camera-panel.js';
import { createAnalysisPanel } from './analysis-panel.js';

// Match the native controls' color scheme by using Claude's semantic palette
// for both the pane surfaces and their foregrounds.
const PANE_COLORS = {
  background: 'clawd_background', shell: 'userMessageBackground', panel: 'userMessageBackgroundHover',
  stage: '#141414', text: 'text', muted: 'inactive', inactive: 'inactive',
  outline: 'promptBorder', goldEdge: '#928263', primary: 'suggestion',
  success: 'success', warning: 'warning', error: 'error', suggestion: 'suggestion',
};
let viewerCounter = 0;
function viewerId(kind) {
  const unique = globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + (++viewerCounter) + '-' + Math.random().toString(36).slice(2);
  return 'framelab-' + unique + '-' + kind;
}

// Task starters go into Claude's own message box to edit and send; the panel has no prompt box.
async function suggest(host, request) {
  const box = await host.prompt.read();
  const typed = box.text.trim() !== '';
  const result = await host.prompt.fill({ text: typed ? '\n' + request : request, mode: typed ? 'append' : 'replace' });
  host.ui.toast(result.isFilled ? 'Edit the request in Claude’s message box, then send it.' : 'Close the open dialog, then try the starter again.');
}

// Presentation: the scientist's words first. Exact identities are not shown; two saved analyses
// that would read the same are told apart by a short id.
const cameraName = (name = '') => name.includes(': ') ? name.slice(name.lastIndexOf(': ') + 2) : name;
function ago(seconds) {
  if (!seconds) return '';
  const minutes = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 60 * 24) return Math.round(minutes / 60) + ' h ago';
  return Math.round(minutes / 60 / 24) + ' d ago';
}
function describe(s, digest, fallback) {
  const item = s.packages.find((p) => p.digest === digest);
  const name = item?.manifest?.name || fallback || 'Analysis';
  const when = ago(item?.report?.time), version = item?.manifest?.version;
  return { name, note: [version && 'version ' + version, when && 'tested ' + when].filter(Boolean).join(' · ') };
}
// Standard experiment paradigms the device can do with classical tracking and motion at about 5 FPS.
// Behaviours such as grooming or rearing need a trained model the camera does not have, so no starter promises them.
const STARTERS = [
  ['Set up the arena', 'Find the edges of the arena and draw them on the video. The arena is 40 cm wide, so work out how many pixels make one centimetre and show it. Warn me on the video if the image is too dark, too bright or out of focus for tracking.'],
  ['Track the animal', 'Track the mouse in the arena. Draw its position and its path over the last few seconds on the video, and save its position for every frame so I can analyse it later.'],
  ['Open field test', 'Run an open field test on the mouse. The arena is 40 cm wide; treat the outer 20% as the edge and the rest as the centre. Show the distance travelled in centimetres, the current speed and the time in the centre and at the edge on the video, and log these values every minute.'],
  ['Detect freezing', 'Detect freezing: the mouse makes almost no movement for at least 1 second. Show FREEZING on the video while it lasts, keep a running freezing percentage, and log when each freezing bout starts and ends.'],
  ['Y-maze alternation', 'The arena is a Y-maze with arms A, B and C. Detect each time the mouse fully enters an arm, show the sequence of arm entries on the video, and calculate the spontaneous alternation percentage. Log every arm entry with its time.'],
  ['Elevated plus maze', 'The arena is an elevated plus maze with two open and two closed arms. Count entries into the open and closed arms and the time spent in each arm and in the centre. Show them on the video and log every arm entry and exit.'],
  ['Moving or resting', 'Classify each moment as moving, resting or freezing from how much the mouse moves. Show the current state on the video and log when each state starts and ends.'],
  ['Count zone entries', 'Count how often the mouse enters a zone I describe, for example the left third of the arena. Show the count on the video and log the time of each entry.'],
];
// Examples shown in the grid, in the old GUI's order and words. Behaviours need a trained model
// the camera may not have, so that request asks Claude to check this first and say so honestly.
const RECOGNISE = ['Recognise behaviours', 'Recognise when the mouse is grooming, rearing, walking or resting. Show the current behaviour on the video and log when each behaviour starts and ends. First check whether this camera can do this; if something it needs is missing, tell me what before building anything.'];
const STANDARD_EXAMPLES = [STARTERS.find(([l]) => l === 'Track the animal'), RECOGNISE, STARTERS.find(([l]) => l === 'Count zone entries')];
// The demo edition offers only its real bundled recipes, never the standard examples.

const CHANGE = ['Change the analysis', 'Change the analysis running on the camera so that '];
// Small additions to whatever already runs; they keep its tracking, so tests stay quick.
const FOLLOW_UPS = [
  ['Add distance and speed', 'Add to the analysis running on the camera, keeping everything it already does: show the distance travelled in centimetres and the current speed on the video. The arena is 40 cm wide.'],
  ['Add a centre zone', 'Add to the analysis running on the camera, keeping everything it already does: treat the outer 20% of the arena as the edge and the rest as the centre, and show the time spent in each on the video.'],
  ['Add freezing', 'Add to the analysis running on the camera, keeping everything it already does: detect freezing, almost no movement for at least 1 second, show FREEZING while it lasts and keep a running freezing percentage.'],
];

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
    button: port ? 'Run saved analysis on current camera' : 'Restart analysis' };
}
function recoveryHealth(s, state) {
  const recovery = s.recovery;
  if (!recovery) return;
  if (recovery.camera !== 'detected') return { word: recovery.camera === 'discovery-unavailable' ? 'Camera discovery unavailable'
    : recovery.camera === 'selection-required' ? 'Choose a camera' : 'No camera detected', color: 'warning' };
  const live = recovery.preview.state === 'live';
  const stopped = ['stopped', 'faulted'].includes(recovery.analysis.state);
  if (stopped) return { word: historyScope(s) === 'usb-port'
      ? live ? 'Camera live · no analysis running' : 'Camera detected · no analysis running'
      : live ? 'Camera live · analysis stopped' : 'Camera detected · analysis stopped', color: live && historyScope(s) === 'usb-port' ? 'success' : 'warning',
    warning: live ? undefined : recovery.preview.reason || 'Camera detected. FrameLab is reconnecting the video. No analysis is running.' };
  if (recovery.analysis.state === 'starting') return { word: 'Starting analysis…', color: 'warning' };
  if (!live) return { word: recovery.preview.state === 'reconnecting' ? 'Reconnecting video…' : 'Connecting camera…', color: 'warning',
    warning: recovery.preview.reason || (recovery.preview.state === 'reconnecting' ? 'No fresh preview frames. FrameLab is reconnecting automatically.' : undefined) };
  if (recovery.preview.kind === 'raw' && recovery.analysis.state === 'running') return { word: 'Camera live · analysis waiting', color: 'warning',
    warning: 'Camera video is live. Waiting for processed analysis video.' };
  if (recovery.preview.kind === 'raw' || recovery.analysis.state === 'none') return { word: 'Camera live', color: 'success' };
  if (state.run?.below_target) return { word: 'Slower than target', color: 'warning',
    warning: `Processing is below its target of ${state.run.target_fps} frames per second. The caption shows the current rate.` };
  return { word: 'Live', color: 'success' };
}
function previousFault(fault) {
  if (!fault) return '';
  const time = Number.isFinite(fault.time) ? ` (${new Date(fault.time * 1000).toLocaleString()})` : '';
  return 'Saved fault' + time + ': ' + (fault.message || JSON.stringify(fault));
}

// The next step: one card, chosen from backend facts. Readiness stays the backend's decision.
function disconnectedBlocker(s, state) {
  if (state.active || s.operation?.state !== 'failed' || !s.operation.message?.includes('analytics is already active on ')) return;
  return s.cameras.find((item) => item.discovered === false && item.state?.active && s.operation.message.includes(item.id));
}
function freshCandidate(s, state) {
  const digest = s.candidate?.digest;
  return !!(s.hasProject && s.candidate?.currentSession !== false && (s.candidate?.dirty
    || digest && digest !== state.active?.digest && digest !== state.previous?.digest));
}
function guide(s, candidate, state) {
  const op = s.operation?.state;
  if (s.canCancel || op === 'preparing' || op === 'cancelling') return { title: 'Testing on the camera…', message: s.operation.message, cancel: true };
  if (op === 'running-operation') return { title: 'Switching the camera…', message: s.operation.message };
  if (s.authoring) return { title: 'Claude is working on your request…', message: 'When Claude finishes a change, it is tested on the camera automatically.' };
  if (disconnectedBlocker(s, state)) return { title: 'Stop the disconnected analysis first', color: 'warning', blocked: true,
    message: 'An analysis is still assigned to a camera that is no longer detected. Stop it under “Analyses on disconnected cameras” below, then run your analysis on the connected camera.' };
  const digest = s.candidate?.digest;
  const fresh = freshCandidate(s, state);
  if (op === 'failed' && s.candidate?.currentSession !== false && (fresh || !candidate?.ready)) return { title: 'That didn’t work', color: 'error',
    message: s.operation.message + ' The camera keeps running what it ran before.',
    action: candidate?.ready && !s.candidate?.dirty ? 'run' : 'prepare',
    starters: [['Ask Claude to fix it', `The last test on the camera failed with this error: ${s.operation.message} Please fix the analysis and test it again.`]] };
  if (fresh && candidate?.ready && !s.candidate.dirty) return { title: 'New analysis ready', color: 'suggestion',
    message: `${describe(s, digest, s.candidate.name).name} passed a test run on ${candidate.report?.frames ?? 'the'} sample frames. Run it, then check the result in the live preview.`, action: 'run' };
  if (fresh) return { title: 'New analysis not tested yet', message: op === 'cancelled' ? s.operation.message : 'Test it on the camera before running it.', action: 'prepare' };
  const demos = s.demo?.options?.map((item) => [item.label, item.prompt]);
  if (state.active) return { title: demos ? 'Choose a demo' : 'What would you like to change?', message: 'Add to what runs now, or describe a change or a different analysis in Claude.', starters: demos || [CHANGE, ...FOLLOW_UPS] };
  return { title: demos ? 'Choose a demo' : 'Tell Claude what to analyse', message: 'Pick a starting point. It goes into Claude’s message box for you to edit and send.', starters: demos || STARTERS };
}

// Each mounted Desktop pane owns its selected views, pending reviews and preview leases.
// All requests, including the final release, are bound to the same authenticated loopback bridge.
export function createNativeWorkspace(connection, request, demos) {
  const pages = new Map(), grid = createNativeGrid(viewerId('grid')), singleGrid = createNativeGrid(viewerId('single'));
  let active = true, initialized, timer, polling = false, acting = false, localDemos;
  let viewMode = 'grid', visibleRender = false, ticks = 0, ticking = false;
  let notice = '', connectionNotice = '', healthyStatusPolls = 0, snapshot, pending, formatDraft, pick, frame, videoSince;
  const api = (path, body) => !active && path !== 'panel/release'
    ? Promise.reject(new Error('This FrameLab sidebar has closed.')) : request(path, body);
  const exampleList = () => (localDemos || snapshot?.demo)?.options?.map(item => [item.label, item.prompt]) || STANDARD_EXAMPLES;
  const analysis = createAnalysisPanel(api, grid, exampleList);
  const refused = () => /refused|classifier|denied/i.test(connectionNotice);
  const rememberDemos = value => { if (Array.isArray(value?.options)) localDemos = value; };

  function health(s, state) {
    const shared = recoveryHealth(s, state);
    if (shared) return shared;
    const run = state.run, fault = state.fault || run?.fault;
    if (fault && !['starting', 'running'].includes(run?.state)) return { word: s.preview && Date.now() - s.preview.receivedAt < 5000
      ? 'Camera live · analysis stopped' : 'Camera detected · analysis stopped', color: 'warning' };
    if (!state.active) {
      const raw = s.state?.raw_previews?.[s.camera];
      if (raw?.fault) return { word: 'Camera unavailable', color: 'error', warning: raw.fault.message || String(raw.fault) };
      if (s.preview && Date.now() - s.preview.receivedAt < 5000) return { word: 'Camera live', color: 'success' };
      videoSince ??= Date.now();
      return Date.now() - videoSince < 10000
        ? { word: 'Connecting camera…', color: 'subtle' }
        : { word: 'Camera unavailable', color: 'warning', warning: 'No new camera video. Check that the camera is connected and streaming.' };
    }
    if (run?.state === 'starting') return { word: 'Starting…', color: 'warning' };
    if (run?.state !== 'running') return { word: 'Not running', color: 'error', warning: 'The analysis is installed but not processing video' + (run?.state ? ` (status: ${run.state}).` : '.') };
    // A bridge that has just started has no frame yet; that is not a stall until it lasts.
    if (s.preview) videoSince = undefined; else videoSince ??= Date.now();
    if (!s.preview && Date.now() - videoSince < 10000) return { word: 'Connecting video…', color: 'subtle' };
    if (!s.preview || Date.now() - s.preview.receivedAt > 5000) return { word: 'Video paused', color: 'warning', warning: 'No new video for a few seconds. The camera or the analysis may have stalled.' };
    if (run.below_target) return { word: 'Slower than target', color: 'warning',
      warning: `Processing ${run.processed_fps?.toFixed(1) ?? '—'} frames per second, below its target of ${run.target_fps}.` };
    return { word: 'Live', color: 'success' };
  }
  async function releaseViewers(host, keep) {
    await Promise.all([grid, singleGrid].filter(g => g !== keep && g.demanding).map(g => g.release(api)));
  }

  async function goGrid(host) {
    viewMode = 'grid';
    analysis.cancelReview();
    await releaseViewers(host, grid);
    if (active) { await grid.refresh(api); host.ui.invalidate('ui.render'); }
  }

  async function selectAnalysisCamera(host, camera) {
    if (!active || acting) return false;
    acting = true;
    grid.error = '';
    host.ui.invalidate('ui.render');
    try {
      await api('camera', { camera });
      invalidateView();
      await grid.refresh(api);
      return true;
    } catch (error) {
      grid.error = 'Could not select the analysis camera: ' + error.message;
      return false;
    } finally {
      acting = false;
      host.ui.invalidate('ui.render');
    }
  }

  async function goProfiles(host) {
    viewMode = 'profiles';
    analysis.cancelReview();
    host.ui.invalidate('ui.render');
    await releaseViewers(host);
    if (active) await analysis.refresh(() => host.ui.invalidate('ui.render'));
  }
  let viewCamera, statusEpoch = 0;
  function clearFrame() { frame = undefined; videoSince = undefined; }
  function invalidateView() { statusEpoch++; clearFrame(); pending = undefined; formatDraft = undefined; }
  function acceptSnapshot(value) {
    const camera = value?.cameras.find((item) => item.discovered && item.id === value.camera)?.id || '';
    if (formatDraft && (camera !== formatDraft.camera || value?.capture?.current?.revision !== formatDraft.previous
        || !value?.capture?.choices?.length)) formatDraft = undefined;
    if (viewCamera !== undefined && viewCamera !== camera) { clearFrame(); pending = undefined; }
    viewCamera = camera; snapshot = value;
  }

  async function refresh(host) {
    if (polling) return;
    polling = true;
    const request = ++statusEpoch;
    try {
      const value = await api('status');
      if (!active || request !== statusEpoch) return;
      acceptSnapshot(value);
      rememberDemos(snapshot.demo);
      if (pick && !snapshot.packages.some((item) => item.digest === pick && item.ready)) pick = undefined;
      if (!connectionNotice || ++healthyStatusPolls >= 2) { connectionNotice = ''; healthyStatusPolls = 0; }
    }
    catch (error) { if (request !== statusEpoch) return; clearFrame(); pending = undefined;
      connectionNotice = error.message; healthyStatusPolls = 0; }
    finally { polling = false; host.ui.invalidate('ui.render'); }
  }
  async function act(host, path, body, review = false) {
    if (!active || acting || connectionNotice) return;
    acting = true; notice = ''; host.ui.invalidate('ui.render');
    try {
      const value = await api(path, body);
      pending = review ? value : undefined;
      await refresh(host);
    } catch (error) { notice = error.message; }
    finally { acting = false; host.ui.invalidate('ui.render'); }
  }
  async function reviewDisconnected(host, camera) {
    if (!active || acting || connectionNotice) return;
    acting = true; notice = ''; host.ui.invalidate('ui.render');
    try {
      let reviewed;
      try { reviewed = await api('disconnected/review', { camera }); }
      catch (error) {
        if (error.message !== 'Unknown operation') throw error;
        const selected = snapshot.cameras.find((item) => item.discovered && item.id === snapshot.camera)?.id;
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
      await refresh(host);
    } catch (error) { notice = error.message; }
    finally { acting = false; host.ui.invalidate('ui.render'); }
  }
  async function demand(host) {
    const g = viewMode === 'grid' ? grid : viewMode === 'single' ? singleGrid : undefined;
    await releaseViewers(host, g);
    if (!active || !g) return;
    if (g === singleGrid && g.slots[0] !== (snapshot?.camera || null)) g.setSlots([snapshot?.camera || null, null]);
    if (!g.visible().length) { if (g.demanding) await g.release(api); return; }
    await g.frames(api);
    if (active && g === singleGrid && viewMode === 'single') frame = g.frameMap.get(snapshot?.camera);
  }

  async function heartbeat(host) {
    if (!active || ticking) return;
    ticking = true;
    try {
      if (!visibleRender) {
        await releaseViewers(host);
        return;
      }
      visibleRender = false;
      if (ticks++ % 2 === 1) {
        if (viewMode === 'single') await refresh(host);
        else await Promise.all([grid.refresh(api), analysis.refresh(() => host.ui.invalidate('ui.render'))]);
      }
      if (active) await demand(host);
    } finally {
      ticking = false;
      if (active) host.ui.invalidate('ui.render');
    }
  }

  function render(host, e, primitives) {
    const { Box, Text, Button: NativeButton, Select: NativeSelect, Link, Svg } = primitives;
    const redraw = () => host.ui.invalidate('ui.render');
    if (!initialized) {
      initialized = (async () => {
        await grid.refresh(api);
        if (!active) return;
        timer = host.clock.every(1000, () => heartbeat(host));
        host.ui.invalidate('ui.render');
        await Promise.all([demand(host), refresh(host), analysis.refresh(redraw)]);
        if (!active) return;
        localDemos = snapshot?.demo || demos();
        host.ui.invalidate('ui.render');
      })();
    }
    visibleRender = active;
    const text = (children, props = {}) => Text({ ...props,
      color: PANE_COLORS[props.color] || (props.dimColor || props.color === 'subtle' ? PANE_COLORS.muted : props.color || PANE_COLORS.text),
      dimColor: false, children: [].concat(children) });
    // The Desktop host owns button labels, fills, and focus indicators. Use its
    // theme-aware secondary controls and put the KonteX accents on the frame.
    const Button = ({ plain, dimColor, variant, wrapLabel, disabled, danger, ...props }) => {
      if (disabled) return Box({ borderStyle: 'single', borderColor: PANE_COLORS.outline,
        backgroundColor: PANE_COLORS.shell, padding: 'xs', children: [
          text(props.label, { color: 'inactive', size: 'footnote', wrap: 'wrap' }),
        ] });
      const button = NativeButton({ ...props, variant: 'secondary', ...(plain ? { plain: true } : {}), dimColor: !!dimColor });
      const accent = danger ? PANE_COLORS.error : variant === 'primary' ? PANE_COLORS.primary : undefined;
      return accent ? Box({ borderStyle: 'single', borderColor: accent, padding: 0, children: [button] }) : button;
    };
    const column = (children, gap = 0) => Box({ flexDirection: 'column', gap, children: children.filter(Boolean) });
    const row = (children) => Box({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
      columnGap: 'sm', rowGap: 'xs', children: children.filter(Boolean) });
    const workspaceLink = Link({ key: 'open-workspace', href: connection.url, label: 'Open camera workspace',
      children: [text('Open camera workspace', { color: 'suggestion', size: 'footnote' })] });
    const regionLink = (camera, slot) => {
      const label = camera.regionNeedsReview ? 'Review area' : camera.region ? 'Edit area' : 'Draw area';
      const href = connection.url.replace('#', '?region=' + encodeURIComponent(camera.id) + '#');
      return Link({ key: 'panel-region-' + slot, href, label,
        children: [text(label, { color: 'suggestion', size: 'footnote' })] });
    };
    const pane = (children) => Box({ key: 'framelab-body', flexDirection: 'column', gap: 'sm',
      padding: 'sm', backgroundColor: PANE_COLORS.background, children: [...children, workspaceLink].filter(Boolean) });
    const baseSelect = ({ label, ...props }) => row([label && text(label, { dimColor: true, size: 'footnote' }), NativeSelect(props)]);
    const Select = (props) => boundedSelect({ Select: baseSelect, Button, column, row, text, redraw }, pages, props);
    const card = (children, color = 'subtle') => Box({ flexDirection: 'column', gap: 'xs', borderStyle: 'single',
      backgroundColor: PANE_COLORS.panel, borderColor: PANE_COLORS[color] || PANE_COLORS.outline,
      padding: 'sm', children: children.filter(Boolean) });
    const strip = (children, color = 'shell', props = {}) => Box({ flexDirection: 'column', gap: 'xs', padding: 'sm',
      backgroundColor: PANE_COLORS[color], borderColor: PANE_COLORS.outline, ...props, children: children.filter(Boolean) });
    const columns = (children) => Box({ flexDirection: 'row', alignItems: 'stretch', columnGap: 'sm', children:
      children.map(child => Box({ flexDirection: 'column', width: '0%', minWidth: 0, flexGrow: 1, children: [child] })) });
    // The device's own words, always visible: it is what the person reads or hands to Claude.
    const message = (value) => text(String(value), { mono: true, wrap: 'wrap' });
    const ask = (request, label = 'Ask Claude to fix it', key = 'ask-fix') => Button({
      key, label, hotkey: 'f', variant: 'primary', onPress: () => suggest(host, request) });

    const selection = (label) => Box({ borderStyle: 'single', borderColor: PANE_COLORS.goldEdge,
      backgroundColor: PANE_COLORS.panel, padding: 'xs', children: [
        text(label, { weight: 'semibold', size: 'footnote', wrap: 'wrap' }),
      ] });
    const tab = (key, label, selected, onPress) => selected ? selection(label) : Button({ key, label, onPress });
    const wide = (e.props?.bodyColumns ?? 64) >= 72;
    const navigation = strip([row([
      Svg && Svg({ source: KONTEX_MARK, alt: 'KonteX', width: 96, height: 12, isInteractive: true }),
      text('FrameLab', { weight: 'semibold', size: 'footnote' }),
      tab('camera-grid-tab', 'Camera Grid', viewMode === 'grid', () => goGrid(host)),
      tab('analysis-profiles-tab', 'Analysis Profiles', viewMode === 'profiles', () => goProfiles(host)),
    ])]);
    const controls = { row, column, text, Button, Select, card, strip, redraw, wide,
      manageTemplates: () => Link({ key: 'manage-prompt-templates', label: 'Manage templates',
        href: connection.url.replace('#', '?templates=1#'),
        children: [text('Manage templates', { color: 'suggestion', size: 'footnote' })] }),
      selectingAnalysis: acting, selectAnalysisCamera: camera => selectAnalysisCamera(host, camera),
      suggest: request => suggest(host, request),
    };
    if (viewMode === 'profiles') return pane([navigation,
      grid.status?.readiness?.warning && text(grid.status.readiness.warning, { color: 'warning', size: 'footnote', wrap: 'wrap' }),
      ...analysis.status(controls), ...analysis.profiles(controls)]);
    if (viewMode === 'grid') {
      return renderNativeGrid(grid, { pane, row, column, columns, text, Button, Select: baseSelect, card, strip, Svg,
        surface: e.surface, wide, selection, redraw, regionLink, bodyColumns: e.props?.bodyColumns, api, navigation,
        analysisStatus: analysis.status(controls), analysisTile: id => analysis.tile(controls, id),
        analysisPrompt: () => analysis.picker(controls, true) });
    }
    // Offline: one plain sentence about why and what to do, then the error itself.
    const starting = !connectionNotice || /no connected MCP tool/.test(connectionNotice);
    const offline = starting ? ['Connecting…', 'warning', 'Starting the ThorVision service. This panel retries by itself.']
      : refused() ? ['Blocked by a permission check', 'error', 'Claude Code’s permission mode did not let this panel connect to the camera service. Press Reconnect to try again. To stop this happening, allow the ThorVision panel’s connection in your permission settings, or use another permission mode.']
      : ['Not connected', 'error', 'The ThorVision service did not answer. Check that the camera device is on and reachable, then press Reconnect.'];
    if (!snapshot) return pane([navigation,
      column([text(offline[0], { weight: 'semibold', color: offline[1], size: 'heading' }),
        text(offline[2], { wrap: 'wrap' })]),
      row([Button({ key: 'refresh', label: 'Reconnect', variant: 'primary', onPress: () => { notice = ''; return refresh(host); } }),
        !starting && ask(`The FrameLab panel cannot reach the ThorVision service. The error was: ${connectionNotice} Please check the bridge and the camera device, and tell me what to do.`, 'Ask Claude to check the connection')]),
      !starting && message(connectionNotice),
      text('Your camera keeps its current analysis while this panel is offline.', { dimColor: true, wrap: 'wrap' }),
      localDemos && card([
        text('Choose a demo', { weight: 'semibold' }),
        text('The recipes are available locally. Connect the camera device before preparing or running an analysis.', { dimColor: true, wrap: 'wrap' }),
        row(localDemos.options.map((item) => Button({ key: 'starter-' + item.label, label: item.label,
          variant: 'primary', onPress: () => suggest(host, item.prompt) }))),
      ]),
    ]);

    const s = snapshot, busy = acting || s.busy || s.authoring || !!connectionNotice;
    const detected = s.cameras.filter((item) => item.discovered);
    const cam = detected.find((item) => item.id === s.camera);
    const state = cam ? s.state.cameras[cam.id] || {} : {};
    const where = cam ? cameraName(cam.name) : 'this camera';
    const candidate = s.packages.find((item) => item.digest === s.candidate?.digest);
    const current = state.active && describe(s, state.active.digest, state.active.name);
    const blocker = disconnectedBlocker(s, state);
    const status = connectionNotice ? { word: 'Connection interrupted', color: 'error' }
      : blocker ? { word: 'Blocked', color: 'warning' } : health(s, state);
    const connectionProblem = connectionNotice && card([
      text('Connection interrupted', { weight: 'semibold', color: 'error', size: 'heading' }),
      text('The camera selection below is last known. Live status and camera controls are unavailable while reconnecting.', { wrap: 'wrap' }),
      row([Button({ key: 'refresh', label: 'Reconnect', variant: 'primary', onPress: () => refresh(host) }),
        ask(`The FrameLab panel cannot reach the ThorVision service. The error was: ${connectionNotice} Please check the bridge and the camera device, and tell me what to do.`, 'Ask Claude to check the connection', 'connection-help')]),
      message(connectionNotice),
    ], 'error');

    // 1. Camera and its health in one word.
    const header = column([
      Box({ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 'md', children: [
        text(cam ? cameraName(cam.name) : 'No camera selected', { weight: 'semibold', size: 'heading' }),
        text(acting ? 'Working…' : status.word, { color: acting ? 'warning' : status.color, weight: 'medium' })] }),
      detected.length && (detected.length > 1 || !cam) && !busy && !pending ? Select({ key: 'camera', label: 'Analysis camera', value: cam ? s.camera : '',
        options: [...(!cam ? [{ value: '', label: 'Choose the analysis camera' }] : []),
          ...detected.map((item) => ({ value: item.id, label: cameraName(item.name) }))],
        onSelect: (camera) => { if (!camera) return; invalidateView(); return act(host, 'camera', { camera }); } })
        : !cam && text(detected.length ? 'Waiting for camera selection.' : 'No camera detected.', { dimColor: true }),
      !pending && Button({ key: 'single-back-profiles', label: 'Back to Analysis Profiles', onPress: () => goProfiles(host) }),
    ]);

    // Confirmation: one focused card in plain sentences, until the user answers.
    if (pending && !busy) {
      const reviewed = s.cameras.find((item) => item.id === pending.camera);
      const reviewedState = s.state.cameras[pending.camera] || state;
      const reviewWhere = reviewed?.discovered ? cameraName(reviewed.name) : 'the disconnected camera';
      const target = pending.action === 'stop' ? undefined : describe(s, pending.digest, s.candidate?.name);
      const now = pending.activeDigest ? describe(s, pending.activeDigest, reviewedState.active?.name) : undefined;
      const tested = s.packages.find((p) => p.digest === pending.digest)?.report;
      // Same-named analyses are told apart by version and when they were tested.
      const label = (item) => item.name + (target && now && target.name === now.name && item.note ? ` (${item.note})` : '');
      const restarting = pending.action === 'apply' && pending.digest === pending.activeDigest;
      const reusingPort = restarting && historyScope(s, pending.camera) === 'usb-port'
        && !['starting', 'running'].includes(reviewedState.run?.state);
      const copy = {
        apply: () => reusingPort ? ['Run the saved analysis on the current camera?', 'Run saved analysis on current camera', [
          `${target?.name || 'The saved analysis'} is saved for this USB connection. Confirm it is appropriate for the connected camera.`,
          'The exact saved package and camera revision are checked again. The new candidate is unchanged.']]
          : restarting ? [`Restart ${target?.name || 'the saved analysis'} on ${reviewWhere}?`, 'Restart analysis', [
          'This restarts the exact saved analysis. The new candidate is unchanged.',
          'The camera and analysis revision are checked again before restarting.']]
          : [`Run ${pending.digest !== s.candidate?.digest ? label(target) : 'the new analysis'} on ${reviewWhere}?`, 'Run on camera', [
          now ? `It replaces ${label(now)}. You can switch back to it afterwards.` : 'Nothing is running on this camera now.',
          tested?.passed && `It passed a test run on ${tested.frames} sample frames. Check the result in the live preview.`]],
        rollback: () => [`Go back to the previous analysis on ${reviewWhere}?`, 'Go back', [
          `${label(target)} replaces ${now ? label(now) : 'what is running now'}. You can switch again afterwards.`]],
        stop: () => [`Stop the analysis on ${reviewWhere}?`, 'Stop analysis', [
          `${now?.name || 'The running analysis'} stops. It stays on the device, so you can run it again later.`]],
      }[pending.action]();
      return pane([
          header,
        card([
          text(copy[0], { weight: 'semibold', size: 'heading', wrap: 'wrap' }),
          text(copy[2].filter(Boolean).join(' '), { wrap: 'wrap' }),
          row([Button({ key: 'confirm', label: copy[1], variant: 'primary', onPress: () => act(host, 'execute', { id: pending.id }) }),
            Button({ key: 'dismiss', label: 'Cancel', variant: 'secondary', onPress: () => { pending = undefined; host.ui.invalidate('ui.render'); } })]),
        ], 'suggestion'),
        notice && card([text('That didn’t go through', { weight: 'semibold', color: 'error' }),
          row([ask(`An action in the FrameLab panel did not go through. The error was: ${notice} Please check what is wrong and tell me what to do next.`)]), message(notice)], 'error'),
      ]);
    }

    // 2. Camera video is available before an analysis is prepared or running.
    const currentFrame = !connectionNotice && cam && frame?.camera === cam.id && Date.now() - frame.receivedAt < 5000 ? frame : undefined;
    const frameWidth = currentFrame?.width || 640, frameHeight = currentFrame?.height || 480;
    const previewScale = Math.min(1, 640 / frameWidth, 480 / frameHeight);
    const svg = Svg && currentFrame && `<svg xmlns="http://www.w3.org/2000/svg" width="${currentFrame.width || 640}" height="${currentFrame.height || 480}" viewBox="0 0 ${currentFrame.width || 640} ${currentFrame.height || 480}"><image href="data:image/jpeg;base64,${currentFrame.jpeg}" width="100%" height="100%"/></svg>`;
    const preview = !Svg ? undefined
      : svg && svg.length <= 131072 ? Svg({ source: svg, alt: `Live camera video from ${where}`,
        width: Math.round(frameWidth * previewScale), height: Math.round(frameHeight * previewScale) })
      : card([text(svg ? 'Open the larger view to see this camera image.' : !cam ? 'Connect and select a camera to see live video.'
          : s.recovery?.preview.reason ? 'Camera detected. Preview is not ready.'
          : s.recovery?.preview.state === 'reconnecting' ? 'Reconnecting camera video…' : 'Connecting to the camera…', { dimColor: true, wrap: 'wrap' })]);
    const run = state.run?.state === 'running' ? state.run : undefined;
    const rawPreview = currentFrame?.kind === 'raw' || s.preview?.kind === 'raw' || !state.active;
    const previewLive = !connectionNotice && (s.recovery ? s.recovery.preview.state === 'live' : !!currentFrame || s.preview && Date.now() - s.preview.receivedAt < 5000);
    const caption = !previewLive ? text(cam ? 'No live preview image yet.' : 'No camera selected.', { dimColor: true }) : rawPreview
      ? text('Live camera preview · no analysis is running on this image.', { dimColor: true, wrap: 'wrap' })
      : current
      ? text([current.name, run?.processed_fps != null && run.processed_fps.toFixed(1) + ' FPS',
        run?.latency_ms_p95 != null && Math.round(run.latency_ms_p95) + ' ms delay'].filter(Boolean).join(' · '), { dimColor: true, wrap: 'wrap' })
      : text('No analysis is running on this camera.', { dimColor: true });
    const warning = status.warning && text(status.warning, { color: status.color, wrap: 'wrap' });

    // The next step, chosen from backend facts.
    const step = connectionNotice ? { title: 'Waiting for the device', message: 'Camera controls resume after the connection recovers.' }
      : !cam ? { title: s.cameraDiscoveryError ? 'Camera discovery unavailable' : detected.length ? 'Choose a camera' : 'No camera detected',
      message: s.cameraDiscoveryError ? 'FrameLab could not read the connected cameras. Check the device connection and try again.' : detected.length ? 'Choose a connected camera above.' : 'Connect a camera to continue.' } : guide(s, candidate, state);
    const failed = step.color === 'error';

    // 3. Four readings that never merge: camera, video, the running analysis, the new analysis.
    const recoveredAnalysis = cam && analysisRecovery(s, state), restart = recoveredAnalysis?.restart;
    const op = s.operation?.state, digest = s.candidate?.digest;
    const fresh = freshCandidate(s, state);
    const idlePort = recoveredAnalysis && !recoveredAnalysis.fault && historyScope(s) === 'usb-port';
    const readings = connectionNotice ? [
      ['Camera', 'Status unavailable', 'warning'], ['Video', 'Disconnected', 'warning'],
      ['Analysis', 'Status unavailable', 'warning'], ['New analysis', 'Status unavailable', 'warning'],
    ] : [
      ['Camera', ...(cam ? ['Detected', 'success'] : [s.cameraDiscoveryError ? 'Discovery unavailable' : 'Not detected', 'warning'])],
      ['Video', ...(!cam ? ['No video'] : previewLive ? ['Live', 'success'] : s.recovery?.preview.state === 'reconnecting' ? ['Reconnecting', 'warning'] : ['Connecting'])],
      ['Analysis', ...(!cam ? ['Unknown'] : recoveredAnalysis.state === 'running' ? state.run?.below_target ? ['Running · below target', 'warning'] : ['Running', 'success']
        : recoveredAnalysis.state === 'starting' ? ['Starting', 'suggestion'] : recoveredAnalysis.state === 'faulted' ? ['Stopped after a fault', 'error']
        : recoveredAnalysis.state === 'stopped' && !idlePort ? ['Stopped', 'warning'] : ['None running'])],
      ['New analysis', ...(s.canCancel || op === 'preparing' || op === 'cancelling' ? ['Testing…', 'suggestion'] : s.authoring ? ['Being changed', 'suggestion']
        : failed ? ['Failed', 'error'] : fresh && candidate?.ready && !s.candidate.dirty ? ['Passed test', 'suggestion'] : fresh ? ['Not tested'] : ['None waiting'])],
    ];
    const ledger = column(readings.map(([label, word, color]) => Box({ flexDirection: 'row', columnGap: 'sm', children: [
      Box({ width: 14, children: [text(label, { dimColor: true })] }),
      text(word, color ? { color, weight: 'medium' } : { dimColor: true })] })));

    // 4. Any problem, in the device's own words, with a way to hand it to Claude.
    const prepareButton = (label) => Button({ key: 'prepare', label, hotkey: 't', variant: 'primary', onPress: () => act(host, 'prepare', {}) });
    const runButton = () => Button({ key: 'run', label: 'Run on camera', hotkey: 'r', variant: 'primary',
      onPress: () => act(host, 'review', { action: 'apply', digest: candidate.digest }, true) });
    const recoveryCopy = recoveryText(s, state);
    const faultText = recoveredAnalysis?.fault && (recoveredAnalysis.fault.message || JSON.stringify(recoveredAnalysis.fault));
    // A fault saved for a USB port is history; it may belong to a camera that is no longer there.
    const currentFault = !!faultText && historyScope(s) !== 'usb-port';
    const problem = notice ? card([
        text('That didn’t go through', { weight: 'semibold', color: 'error' }),
        row([ask(`An action in the FrameLab panel did not go through. The error was: ${notice} Please check what is wrong and tell me what to do next.`)]),
        message(notice),
      ], 'error')
      : failed ? card([
        text(step.title, { weight: 'semibold', color: 'error' }),
        text('The camera keeps running what it ran before.', { wrap: 'wrap' }),
        row([ask(step.starters[0][1]), !busy && (step.action === 'run' && cam ? runButton() : step.action === 'prepare' ? prepareButton('Test again') : undefined)]),
        message(s.operation.message),
      ], 'error')
      : restart ? card([
        text(recoveryCopy.title, { weight: 'semibold', color: currentFault ? 'error' : undefined }),
        text(recoveryCopy.message, { dimColor: !currentFault, wrap: 'wrap' }),
        row([faultText && ask(`The analysis ${current?.name || 'on the camera'} stopped with this fault: ${faultText} Please find the cause, fix the analysis and test it again.`),
          !busy && restart.ready && Button({ key: 'restart-analysis', label: recoveryCopy.button, variant: 'secondary',
            onPress: () => act(host, 'review', { action: 'apply', digest: restart.digest }, true) }),
        ]),
        faultText && message(faultText),
        faultText && Number.isFinite(recoveredAnalysis.fault.time) && text(`Saved by the device on ${new Date(recoveredAnalysis.fault.time * 1000).toLocaleString()}.`, { dimColor: true, wrap: 'wrap' }),
      ], currentFault ? 'error' : 'warning')
      : undefined;

    // 5. The next step: what to do, how to ask Claude, and the one action that moves it forward.
    const action = busy ? undefined
      : step.action === 'run' && cam ? runButton()
      : step.action === 'prepare' ? prepareButton('Test on camera')
      : undefined;
    const nextStep = !failed && card([
      column([text(step.title, { weight: 'semibold', color: step.color }), step.message && text(step.message, { dimColor: true, wrap: 'wrap' })]),
      (action || (!connectionNotice && step.cancel && s.canCancel)) && row([action,
        !connectionNotice && step.cancel && s.canCancel && Button({ key: 'cancel-job', label: 'Cancel test', variant: 'secondary', onPress: () => act(host, 'cancel', {}) })]),
      step.starters && !busy && row(step.starters.map(([label, request]) =>
        Button({ key: 'starter-' + label, label, variant: 'primary', onPress: () => suggest(host, request) }))),
    ], step.color || 'subtle');

    // 6. Analysis on this camera: none, or any analysis that passed its test. Picking only selects.
    const readyPackages = s.packages.filter((item) => item.ready && (!s.demo || s.demo.options.some((option) => option.digest === item.digest)));
    const onCamera = state.active?.digest || '';
    const entries = [{ value: '', label: 'No analysis' },
      ...(onCamera && !readyPackages.some((item) => item.digest === onCamera) ? [{ value: onCamera, label: current.name }] : []),
      ...readyPackages.map((item) => { const d = describe(s, item.digest); return { value: item.digest, label: [d.name, d.note].filter(Boolean).join(' · ') }; }),
    ].map((item, index, all) => all.some((other, at) => at !== index && other.label === item.label) ? { ...item, label: item.label + ' · ' + item.value.slice(0, 8) } : item)
      .map((item) => item.value === onCamera ? { ...item, label: item.label + ' · on camera' } : item);
    const chosen = pick !== undefined && entries.some((item) => item.value === pick) ? pick : onCamera;
    const changed = chosen !== onCamera, canSwitch = !busy && !!cam && changed && !blocker;
    const chosenPackage = readyPackages.find((item) => item.digest === chosen);
    const choose = (value) => { if (!busy) { pick = value; host.ui.invalidate('ui.render'); } };
    const analysisPicker = !busy && (entries.length <= 4
      ? Box({ key: 'package', flexDirection: 'column', gap: 1, children: entries.map((item) => {
        const selected = item.value === chosen;
        return Box({ key: 'package-row-' + (item.value || 'none'), flexDirection: 'column',
          borderStyle: 'single', borderColor: selected ? PANE_COLORS.goldEdge : PANE_COLORS.outline,
          backgroundColor: selected ? PANE_COLORS.panel : PANE_COLORS.shell, paddingX: 1,
          children: [Button({ key: 'package-' + (item.value || 'none'),
            label: (selected ? 'Selected: ' : '') + item.label, wrapLabel: true,
            onPress: () => choose(item.value) })] });
      }) })
      : Select({ key: 'package', label: 'Analysis', value: chosen, options: entries, onSelect: choose }));
    const capture = s.capture, formats = capture?.choices || [];
    let formatControls;
    if (cam && (capture?.current || formats.length)) {
      const current = capture.current;
      const redraw = () => host.ui.invalidate('ui.render');
      const draft = formatDraft;
      const sizes = [...new Set(formats.map(f => f.size || 'Formats'))];
      const format = formats.find(f => f.id === draft?.choice);
      formatControls = card([
        current && text('Current format: ' + current.label),
        current && !formats.length && text(capture.message, { dimColor: true }),
        !busy && !draft && formats.length > 0 && Button({ key: 'capture-edit', label: current ? 'Change camera format' : 'Choose camera format',
          onPress: () => { formatDraft = { camera: cam.id, previous: current?.revision, size: sizes.includes(current?.size) ? current.size : sizes[0] }; redraw(); } }),
        !busy && draft && column([
          text('Resolution', { weight: 'semibold' }),
          Select({ key: 'capture-size', label: 'Resolution', value: draft.size,
            options: sizes.map(size => ({ value: size, label: size })),
            onSelect: size => { formatDraft = { ...draft, size, choice: undefined }; redraw(); } }),
          Select({ key: 'capture-format', label: 'Format', value: draft.choice || '',
            options: [{ value: '', label: 'Choose a format' }, ...formats.filter(f => (f.size || 'Formats') === draft.size)
              .map(f => ({ value: f.id, label: f.mode || f.label }))],
            onSelect: choice => { formatDraft = { ...draft, choice }; redraw(); } }),
          row([format && Button({ key: 'capture-apply', label: current ? 'Restart camera' : 'Start camera preview',
            onPress: () => {
              if (formatDraft !== draft) return;
              const body = { camera: draft.camera, choice: format.id };
              formatDraft = undefined;
              return current ? act(host, 'preview/restart', { ...body, previous: draft.previous }) : act(host, 'preview/start', body);
            } }),
            Button({ key: 'capture-cancel', label: 'Cancel', onPress: () => { formatDraft = undefined; redraw(); } })]),
        ], 1),
      ]);
    }
    const analyses = card([
      text('Analysis on this camera', { weight: 'semibold' }),
      analysisPicker || text(connectionNotice ? 'Reconnect the device before choosing an analysis.' : 'Wait for the current operation to finish before choosing an analysis.', { dimColor: true, wrap: 'wrap' }),
      text(connectionNotice ? 'Saved choices will be refreshed when the device reconnects.'
        : !cam ? 'Connect a camera to switch analyses.'
        : blocker ? 'Stop the analysis on the disconnected camera first.'
        : changed ? chosenPackage ? `Passed a test run on ${chosenPackage.report?.frames ?? '—'} sample frames. Nothing changes on the camera until you confirm.` : 'Nothing changes on the camera until you confirm.'
        : readyPackages.length ? 'Pick another entry to switch. Only analyses that passed a test run are listed.'
        : 'No saved analyses are ready for the current device runtime. Ask Claude to prepare and test one.', { dimColor: true, wrap: 'wrap' }),
      row([
        canSwitch && Button({ key: 'run-other', label: chosen === '' ? 'Stop analysis' : 'Switch analysis', variant: 'secondary',
          onPress: () => canSwitch && act(host, 'review', chosen === '' ? { action: 'stop' } : { action: 'apply', digest: chosen }, true) }),
        !busy && state.active && !(canSwitch && chosen === '') && Button({ key: 'stop', label: 'Stop analysis', plain: true, dimColor: true,
          onPress: () => act(host, 'review', { action: 'stop' }, true) }),
      ]),
    ]);
    const disconnected = s.cameras.filter((item) => item.discovered === false && item.state?.active);
    const disconnectedControls = disconnected.length && card([
      text('Analyses on disconnected cameras', { weight: 'semibold' }),
      text('These analyses are saved against cameras that are no longer detected.', { dimColor: true, wrap: 'wrap' }),
      !busy && row(disconnected.map((item) => Button({ key: 'stop-disconnected-' + item.id,
        label: 'Stop ' + describe(s, item.state.active.digest, item.state.active.name).name,
        variant: 'secondary', onPress: () => reviewDisconnected(host, item.id) }))),
    ]);

    return pane([navigation,
      header,
      connectionProblem,
      !connectionNotice && problem,
      column([preview, caption, warning]),
      formatControls,
      ledger,
      nextStep,
      analyses,
      disconnectedControls,
    ]);
  }

  async function close() {
    active = false;
    timer?.cancel();
    invalidateView();
    await Promise.all([grid, singleGrid].filter(g => g.demanding).map(g => g.release(request)));
  }
  return { render, close };
}
