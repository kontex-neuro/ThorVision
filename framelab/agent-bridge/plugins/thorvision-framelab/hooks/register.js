import { createNativeWorkspace } from './native-workspace.js';

// Claude owns chat and authentication. A Desktop pane and a browser tab are independent preview viewers.
const SERVER = 'plugin:framelab:framelab';
const PANE_ID = 'framelab';
const COLORS = { text: 'text', muted: 'inactive', warning: 'warning', error: 'error', link: 'suggestion' };

let nativeWorkspace;
let launch;            // { phase: 'connecting' | 'ready' | 'error', url?, error? }
let inflight;          // the launch or retry in progress; repeated /framelab joins it
let sessionGeneration = 0, paneGeneration = 0;
let connection;        // { api, url, token } from open_control_panel
let editing = false;
let localDemos;
let catalogChecked = false;
let operatorOutputTarget, operatorConversationActive = false, operatorConnectionIdentity, operatorIOSeen = false;

// ---- connection -------------------------------------------------------------

// Error text shown in the pane or returned to chat never carries the session token or a link.
function safeError(error, token = connection?.token) {
  let text = String(error?.message || error || 'Unknown error');
  if (token) text = text.split(token).join('[hidden]');
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link hidden]')
    .replace(/\b(token|bearer)([=:\s]+)\S+/gi, '$1$2[hidden]').slice(0, 500);
}

function rememberOperatorConnection(value) {
  const identity = value.api + '\0' + value.token;
  if (operatorConnectionIdentity && operatorConnectionIdentity !== identity) {
    operatorOutputTarget = undefined; operatorConversationActive = false;
  }
  operatorConnectionIdentity = identity;
}

function isPanelConnection(value) {
  if (typeof value?.token !== 'string' || !value.token || typeof value.api !== 'string' || typeof value.url !== 'string') return false;
  const loopback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/i;
  const api = loopback.exec(value.api);
  const separator = value.url.indexOf('/#');
  const web = separator > 0 && loopback.exec(value.url.slice(0, separator));
  return !!(api && web && api[1] === web[1] && Number(api[1]) <= 65535 && value.url.slice(separator + 2) === value.token);
}

// Asks this session's FrameLab MCP server for its connection; this is also the stored-connection check
// before a digital-I/O turn. It is local MCP data, not a device call.
async function readConnection($, pane) {
  const generation = sessionGeneration;
  const result = await $.mcp.call(SERVER, 'open_control_panel', {});
  if (generation !== sessionGeneration) throw new Error('This FrameLab session has ended.');
  if (pane !== undefined && pane !== paneGeneration) throw new Error('The FrameLab sidebar was closed.');
  const text = result?.content?.find?.((item) => item.type === 'text')?.text;
  if (!result || result.isError) throw new Error(text || 'The FrameLab MCP server is unavailable.');
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('The FrameLab MCP server returned an unreadable connection.'); }
  if (!isPanelConnection(value))
    throw new Error('The selected FrameLab MCP connection could not be identified.');
  if (launch?.bridge && (launch.bridge.api !== value.api || launch.bridge.token !== value.token)) {
    const previous = nativeWorkspace;
    nativeWorkspace = undefined;
    if (launch?.phase === 'ready') launch = { phase: 'ready', url: value.url, bridge: value };
    if (previous) await previous.close();
    if (generation !== sessionGeneration || (pane !== undefined && pane !== paneGeneration))
      throw new Error('The FrameLab sidebar was closed.');
  }
  rememberOperatorConnection(value);
  connection = value;
  return value;
}

async function connect($) {
  if (!connection) await readConnection($);
}

async function loadDemoCatalog($) {
  if (catalogChecked) return;
  catalogChecked = true;
  const generation = sessionGeneration;
  // Optional local catalog; standard runtimes do not expose the tool.
  try {
    const demos = await $.mcp.call(SERVER, 'get_demo_recipes', {});
    if (generation === sessionGeneration && !demos.isError)
      rememberDemos(JSON.parse(demos.content.find((item) => item.type === 'text').text));
  } catch {}
}

// The native viewer keeps its original credentials until it releases its own lease.
async function request($, current, path, body) {
  let response;
  try {
    response = await $.http.fetch(current.api + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + current.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (connection === current) connection = undefined;
    throw new Error(safeError(error, current.token));
  }
  if (response.status === 401 && connection === current) connection = undefined;
  try {
    const value = JSON.parse(response.text);
    if (!response.ok) throw new Error(value.error || 'Device operation failed');
    return value;
  } catch (error) { throw new Error(safeError(error, current.token)); }
}

async function api($, path, body) {
  await connect($);
  return request($, connection, path, body);
}

// ---- launcher ---------------------------------------------------------------

function once(task) {
  if (!inflight) {
    const request = task().finally(() => { if (inflight === request) inflight = undefined; });
    inflight = request;
  }
  return inflight;
}

async function fetchLink($) {
  const generation = paneGeneration;
  launch = { phase: 'connecting' };
  $.ui.invalidate('ui.render');
  let next;
  try { const bridge = await readConnection($, generation); next = { phase: 'ready', url: bridge.url, bridge }; }
  catch (error) { next = { phase: 'error', error: safeError(error) }; }
  if (generation !== paneGeneration) return;
  launch = next;
  $.ui.invalidate('ui.render');
}

// Exact /framelab: open (or focus and reuse) the one pane, then fetch the link. Concurrent launches share one.
const openLauncher = ($) => once(async () => {
  const generation = paneGeneration;
  const ready = launch?.phase === 'ready' && !!connection;
  if (!ready && nativeWorkspace) { const previous = nativeWorkspace; nativeWorkspace = undefined; await previous.close(); }
  if (!ready) launch = { phase: 'connecting' };
  try {
    await $.ui.open({ id: PANE_ID, title: 'ThorVision FrameLab', focus: true, closeOnEscape: true,
      rows: 30, columns: 64 });
  } catch (error) {
    if (generation === paneGeneration) launch = undefined;
    return { text: 'ThorVision FrameLab could not open its pane: ' + safeError(error) + ' Run /framelab to try again.' };
  }
  if (generation === paneGeneration && !ready) await fetchLink($);
  return {};
});

// Pass only the operations used by the human pane into its per-viewer state.
function desktopHost($) {
  return {
    ui: { invalidate: () => $.ui.invalidate('ui.render'), toast: message => $.ui.toast(message) },
    clock: { every: (ms, callback) => $.clock.every(ms, callback) },
    prompt: { read: () => $.prompt.read(), fill: options => $.prompt.fill(options) },
  };
}

async function renderLauncher($, e) {
  const { Box, Text, Link, Button } = $.ui.resolve(e);
  const text = (value, color = COLORS.text, props = {}) => Text({ color, dimColor: false, wrap: 'wrap', ...props, children: [value] });
  const state = launch || { phase: 'connecting' };
  if (state.phase === 'ready' && e.surface === 'desktop') {
    const primitives = $.ui.resolve(e);
    if (primitives.Svg && primitives.Select && Button && Link) {
      const current = state.bridge;
      nativeWorkspace ??= createNativeWorkspace(current, (path, body) => request($, current, path, body), () => localDemos);
      return nativeWorkspace.render(desktopHost($), e, primitives);
    }
  }
  const body = state.phase === 'ready' ? [
    Link ? Link({ key: 'open-workspace', href: state.url, label: 'Open camera workspace', children: [text('Open camera workspace', COLORS.link)] })
      : text('This surface cannot open links. Run /framelab in Claude Code Desktop or a terminal that supports links.', COLORS.warning),
    text('Live video and the reviewed camera controls open in your browser.', COLORS.muted),
  ] : state.phase === 'error' ? [
    text('Could not get the camera workspace link', COLORS.error, { weight: 'semibold' }),
    text(state.error, COLORS.text, { mono: true }),
    Button && Button({ key: 'retry', label: 'Retry', variant: 'primary', onPress: () => once(() => fetchLink($)) }),
  ] : [text('Connecting…', COLORS.warning)];
  return Box({ key: 'framelab-body', flexDirection: 'column', gap: 1, padding: 1,
    children: body.filter(Boolean) });
}

// A static bare /framelab skill normally comes from the installer. Only when none is listed (a
// plugin-only install) is the bare name registered once; a refusal never aborts session start.
async function registerFallbackCommand($) {
  let listed;
  try { listed = await $.command.list(); } catch { return; }
  if (!Array.isArray(listed) || listed.some((command) => command?.name === 'framelab')) return;
  try { await $.command.register({ name: 'framelab', description: 'Open the ThorVision FrameLab camera workspace', immediate: true }); } catch {}
}

// ---- authoring and demos ----------------------------------------------------

const unavailable = (reason) => `ThorVision editing is unavailable for this turn: ${reason} Do not modify the analytics extension project or call prepare_extension this turn. Answer normally and report this reason. If no camera is selected for the prompt, tell the user to open Analysis Profiles from /framelab and select Camera for this prompt in Ask the Agent to build or edit an analysis.`;
const GUIDE = `This is a ThorVision FrameLab authoring session. Use the ThorVision MCP tools to inspect the SDK, device capabilities and existing project before editing. Write only the extension project. Preserve original frame association and camera isolation. Use real processing; never substitute simulated detections. Finish changes with prepare_extension: it validates, reuses compatible dependencies automatically, installs through the temporary PC proxy when needed, and tests the exact candidate. Report actual errors and measured performance. The mod also checks preparation when your turn finishes. The developer pre-deploys and maintains the service; all user operations use its API. Do not ask the user to connect over SSH, request reuse or run validation manually. If the API is unavailable, report its error for the developer; do not deploy the service or fall back to SSH. Activation, rollback and cleanup belong to the human ThorVision controls; never call the local control HTTP actions or activate through shell commands. Tell the user to open Camera Grid in /framelab, select the tested profile on the intended tile, and click Review & run. Do not paste the workspace link into chat. Device tests use fixture frames, not a detection-accuracy benchmark.`;

// Only explicit FrameLab analysis or software-authoring requests take the editing lock; other chat is untouched.
const ANALYSIS_SUBJECT = /\b(?:framelab|thorvision|(?:camera|video|image|tracking) (?:analysis|analytics|callback|extension|processor|tracker|detector)|(?:mouse|animal|object|people|motion) (?:tracker|detector))\b/i;
const EDIT = /\b(?:build|create|write|make|add|change|modify|update|fix|edit|implement|prepare|test|restore|continue)\b/i;
const VISUAL_ACTION = /\b(?:track|detect|count|recogni[sz]e|classify|measure|draw|overlay)\b/i;
const VISUAL_SUBJECT = /\b(?:framelab|thorvision|camera|video|frame|arena|mouse|animal|people|person|behavio[u]?rs?|zone (?:entries|crossings))\b/i;
const authoringRequest = (text) => (ANALYSIS_SUBJECT.test(text) && EDIT.test(text))
  || (VISUAL_ACTION.test(text) && VISUAL_SUBJECT.test(text)) || demoRequests(text).length > 0;

function rememberDemos(value) {
  const options = value?.options;
  if (value?.schema !== 'framelab.demo-catalog/1' || !Array.isArray(options) || options.length !== 2) return;
  if (new Set(options.map((item) => item?.id)).size !== 2 || !options.every((item) =>
    ['person-detector', 'three-zone-entries'].includes(item?.id) && typeof item.label === 'string' && item.label &&
    typeof item.prompt === 'string' && item.prompt && /^[a-f0-9]{64}$/.test(item.digest || ''))) return;
  localDemos = value;
}

function demoRequests(text) {
  const paragraphs = text.split(/\r?\n/).map((line) => line.trim());
  return localDemos?.options.filter((item) => paragraphs.includes(item.prompt.trim())) || [];
}

function demoContext(demo) {
  return `This request selects the built-in ${demo.id} demo. Reproduce its frozen implementation automatically; the user-facing request deliberately omits installation details. Call get_demo_recipes, then restore_demo_recipe with id "${demo.id}". The expected package digest is ${demo.digest} and configuration is exactly {}. Do not generate, rewrite, or edit implementation code. Verify the returned identity and complete frozen recipe at recipe_directory, with the separate callback copy at package_directory. Inspect the target SDK/capabilities, call prepare_extension, and compare the actual package, model, dependency and configuration identities with the frozen recipe. Report environment drift or a failed verification rather than changing pinned identities or substituting regenerated code. If other text requests changes to the frozen implementation, explain that difference and clarify before editing. Preserve any running analysis. Camera activation, stopping, rollback and cleanup remain human-reviewed controls. After the exact recipe passes, tell the user to open Camera Grid in /framelab and select Review & run on the intended tile; never activate it yourself.`;
}

// ---- direct digital I/O -----------------------------------------------------

const DIO_GUIDE = 'This is direct operator-requested digital I/O on the selected FrameLab device, separate from camera callback authoring. Use get_digital_io and set_digital_outputs only for this I/O action; do not create or edit a callback, begin an authoring operation, call prepare_extension, finalize a camera project, or activate/stop an analysis. Read get_digital_io first and follow its authoritative compatibility, ready/freshness and valid-mask result. For a printed box connector, require the current qualified protocol-4 box mapping or a separately verified operator mapping; legacy logical protocol support does not establish box wiring. The current box exposes OUT1–4 (bits 0–3); internal channels 5–8 are physically unqualified. Digital OUT2 is the external TTL connector, not camera-status RGB LED2/GPIO20. Send one masked write only for the operator-requested action and preserve all other outputs. Require the tool\'s matched confirmation; an uncertain HIGH must never be replayed automatically. On conflict, read fresh status and report it; do not silently fetch a revision and resend. A later explicit LOW/Stop is a new action even after uncertain HIGH. If fresh status already confirms the requested LOW, report it without an unnecessary write. Until I say stop means leave the requested latch set, not an agent polling loop, pulse or unrequested timeout. MCP disconnect does not clear it while SPI polling continues; polling-loss watchdog protection is not an agent-session lease. Report confirmed FPGA latch readback separately from the operator\'s visual LED observation; never claim the LED is lit or off from an acknowledgment alone. No SSH, direct SPI/HTTP writes, second publisher or callback hardware/network/MCP access.';

function digitalIORequest(text) {
  const message = text.trim();
  if (/^(?:please\s+)?(?:stop|turn\s+(?:it|that)\s+off|switch\s+(?:it|that)\s+off|stop\s+(?:it|that))(?:\s+(?:now|please))?[.!]?$/i.test(message)) {
    // A bare stop is only digital I/O in a chat that has already talked about digital I/O.
    if (!operatorIOSeen) return;
    return operatorConversationActive && operatorOutputTarget
      ? { kind: 'stop', mask: operatorOutputTarget, values: 0 }
      : { kind: 'clarify', reason: 'No prior explicit digital-output control target is known. Ask whether the user means a particular digital output or the camera analysis; do not infer a channel or actuate anything.' };
  }
  const channels = [...message.matchAll(/\b(?:digital\s*)?out(?:put)?(?:\s+channel)?\s*([1-8])\b/gi)].map((match) => Number(match[1]));
  // Explicit hardware wording only: "digital output 2", "DIO" or a connector name such as "OUT2".
  const mentionsIO = /\bdigital\s*(?:i\s*\/\s*o|in(?:put)?s?|out(?:put)?s?)\b|\b(?:dio|tdio|get_digital_io|set_digital_outputs)\b|\bout\s*\d+\b/i.test(message);
  const otherLed = /\bgpio\s*20\b|\b(?:camera|status|rgb)[^.!?\n]{0,40}\bled\s*2\b/i.test(message);
  if (otherLed || (!mentionsIO && /\bled\s*2\b/i.test(message)))
    return { kind: 'clarify', reason: 'Camera-status RGB LED2/GPIO20 is not the external digital OUT2 TTL connector. Explain the distinction and clarify the requested hardware; do not call set_digital_outputs or prepare a camera package for it.' };
  if (!mentionsIO) return;
  if (/\b(if|when|whenever|while|automatically|callback|processor|python|detect|detects|detection|track|tracking|overlay|analysis)\b/i.test(message)
      || /\b(each|every)\s+time\b/i.test(message))
    return { kind: 'clarify', reason: 'This mixes camera/callback work or conditional automation with hardware control. Clarify the independent operator action first. Camera callbacks stay isolated and cannot call MCP, network, SPI or digital-output tools; do not implement hardware access inside setup/process or run an automatic output loop.' };
  if (channels.some((channel) => channel > 4) || /\bout(?:put)?\s*(?:0|[9]|\d{2,})\b/i.test(message)
      || /\bout(?:put)?\s*\d\s*[-–]\s*\d/i.test(message))
    return { kind: 'clarify', reason: 'Confirm a qualified box connector OUT1–4 before changing outputs. Channels 5–8 are internal and physically unqualified; do not invent a connector or interpret a range as one bit.' };
  const control = /\b(turn|switch|set|drive|make|clear|raise|lower|toggle|blink|enable|disable)\b|\bset_digital_outputs\b/i.test(message);
  if (!control) return { kind: 'read' };
  const high = /\b(on|high|raise|enable)\b/i.test(message), low = /\b(off|low|clear|lower|disable)\b/i.test(message);
  if (!channels.length || high === low || /\b(toggle|blink)\b/i.test(message))
    return { kind: 'clarify', reason: 'Ask which qualified digital output and explicit HIGH or LOW action the operator wants. Do not guess a channel, toggle, blink or change outputs while the request is ambiguous.' };
  const mask = channels.reduce((value, channel) => value | (1 << (channel - 1)), 0);
  return { kind: 'write', mask, values: high ? mask : 0 };
}

function digitalIOContext(request) {
  if (request.kind === 'clarify') return request.reason;
  if (request.kind === 'read') return DIO_GUIDE + ' This request is read-only: inspect get_digital_io and report its state; do not write outputs or replace the remembered operator control target.';
  const target = `The requested output mask is ${request.mask}; the explicit set_digital_outputs arguments are {"mask":${request.mask},"values":${request.values}}. Preserve every bit outside this mask.`;
  return DIO_GUIDE + ' ' + target + (request.kind === 'stop'
    ? ' This short stop refers to the last explicit operator output target only if the conversation still confirms that target. If intervening context makes it ambiguous, ask which output/action to stop before writing. Read fresh status, then clear only this mask; never stop the camera analysis.'
    : ' Remember this explicit output target for the operator\'s later Stop; a status read alone does not choose or replace it.');
}

function forgetOperator() {
  operatorOutputTarget = undefined; operatorConversationActive = false; operatorConnectionIdentity = undefined; operatorIOSeen = false;
}

// ---- hooks ------------------------------------------------------------------

export function register(on) {
  on('session.start', async ($, e, next) => {
    forgetOperator();
    await registerFallbackCommand($);
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    const previous = nativeWorkspace;
    nativeWorkspace = undefined;
    if (previous) await previous.close();
    if (editing && connection) { try { await api($, 'authoring/finish', { aborted: true }); } catch {} }
    sessionGeneration++; paneGeneration++;
    launch = undefined; inflight = undefined; connection = undefined; localDemos = undefined; catalogChecked = false;
    editing = false;
    forgetOperator();
    return next(e);
  });

  // Only the exact /framelab command is handled; no other static or dynamic aliases.
  on('command.run', { command: 'framelab' }, openLauncher);
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE_ID) {
      paneGeneration++; launch = undefined; inflight = undefined;
      const previous = nativeWorkspace;
      nativeWorkspace = undefined;
      if (previous) await previous.close();
    }
    return next(e);
  });

  on('prompt.submit', async ($, e, next) => {
    const withContext = (...items) => next({ ...e, context: [...(e.context || []), ...items] });
    let io = digitalIORequest(e.text);
    if (io) {
      operatorIOSeen = true;
      try { await readConnection($); io = digitalIORequest(e.text); }
      catch { operatorOutputTarget = undefined; operatorConversationActive = false;
        return withContext('The selected digital-I/O device connection could not be confirmed. Report that connection error and clarify the target before changing any output. Do not prepare or activate a camera analysis.'); }
      if (io.kind === 'write') { operatorOutputTarget = io.mask; operatorConversationActive = true; }
      if (io.kind === 'clarify') operatorConversationActive = false;
      return withContext(digitalIOContext(io));
    }
    operatorConversationActive = false;
    if (!authoringRequest(e.text)) return next(e);
    // Never drop the prompt: a dropped prompt looks like Claude stopped answering.
    try { await connect($); await loadDemoCatalog($); } catch (error) { return withContext(unavailable(safeError(error))); }
    const demos = demoRequests(e.text);
    if (demos.length > 1) return withContext('This message contains both built-in demo requests. Ask which demo the user wants before proceeding. Do not select, restore, edit, prepare or activate either demo until the choice is clear.');
    try {
      // Very large chat input can still start an ordinary turn; keep it unavailable rather than saving a preview.
      const body = { submitted_prompt: e.text };
      try { await api($, 'authoring/begin', body); }
      catch (error) {
        if (!String(error?.message || error).includes('exceeds 1024 KiB')) throw error;
        await api($, 'authoring/begin', {});
      }
      editing = true;
    }
    catch (error) { return withContext(unavailable(safeError(error))); }
    return withContext(GUIDE, ...(demos.length ? [demoContext(demos[0])] : []));
  }).catch(($, e, next) => next(authoringRequest(e.text)
    ? { ...e, context: [...(e.context || []), unavailable('the editing turn could not start.')] } : e));

  on('turn.complete', async ($, e, next) => {
    if (editing && !e.agentId && connection) {
      editing = false;
      try { await api($, 'authoring/finish', { aborted: e.isAborted === true }); } catch {}
    }
    return next(e);
  });

  // Only a mounted native Desktop pane starts a viewer. Terminal receives the browser link.
  on('ui.render', { component: 'Pane' }, async ($, e, next) => e.requestId === PANE_ID ? renderLauncher($, e) : next(e));
}
