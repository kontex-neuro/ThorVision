// Claude owns chat and authentication. The FrameLab panel and every human control are in
// ThorVision Desktop; this mod only brings that panel forward and adds turn guidance.
const SERVER = 'plugin:framelab:framelab';

let inflight;          // the /framelab request in progress; a repeated /framelab joins it
let sessionGeneration = 0;
let localDemos;
let catalogChecked = false;
let operatorOutputTarget, operatorConversationActive = false, operatorIOSeen = false;

// Error text returned to chat never carries a link or a token.
function safeError(error) {
  return String(error?.message || error || 'Unknown error')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[link hidden]')
    .replace(/\b(token|bearer)([=:\s]+)\S+/gi, '$1$2[hidden]').slice(0, 500);
}

const resultText = (result) => result?.content?.find?.((item) => item.type === 'text')?.text;

// ---- /framelab ----------------------------------------------------------------

// Exact /framelab asks the FrameLab MCP server to bring the FrameLab panel forward in ThorVision Desktop.
async function showInDesktop($) {
  let result;
  try { result = await $.mcp.call(SERVER, 'open_control_panel', {}); }
  catch (error) { return { text: 'ThorVision FrameLab could not reach its tools: ' + safeError(error) }; }
  if (!result || result.isError)
    return { text: safeError(resultText(result) || 'The FrameLab MCP server is unavailable.') };
  return { text: 'The FrameLab panel is open in ThorVision Desktop, beside the camera settings. '
    + 'Describe your task, saved analyses and agent activity are in its "FrameLab tools" dialog.' };
}

function once(task) {
  if (!inflight) {
    const request = task().finally(() => { if (inflight === request) inflight = undefined; });
    inflight = request;
  }
  return inflight;
}

// A static bare /framelab skill normally comes from the installer. Only when none is listed (a
// plugin-only install) is the bare name registered once; a refusal never aborts session start.
async function registerFallbackCommand($) {
  let listed;
  try { listed = await $.command.list(); } catch { return; }
  if (!Array.isArray(listed) || listed.some((command) => command?.name === 'framelab')) return;
  try { await $.command.register({ name: 'framelab', description: 'Show the FrameLab panel in ThorVision Desktop', immediate: true }); } catch {}
}

// ---- authoring and demos ----------------------------------------------------

const GUIDE = `This is a ThorVision FrameLab authoring session. Use the ThorVision MCP tools to inspect the SDK, device capabilities and existing project before editing. Write only the extension project. Preserve original frame association and camera isolation. Use real processing; never substitute simulated detections. Finish changes with prepare_extension: it validates, reuses compatible dependencies automatically, and tests the exact candidate. Report actual errors and measured performance. The FrameLab tools reach the device only through ThorVision Desktop; if they answer that ThorVision Desktop is not running, ask the user to start it and connect the device there. Never ask for a device address, SSH or another route. Run, stop, switch and delete of an analysis are confirmed by the user in ThorVision Desktop; you cannot do them. When the tested analysis is ready, tell the user to run it from the FrameLab panel beside the camera settings in ThorVision Desktop. Device tests use fixture frames, not a detection-accuracy benchmark.`;

// Only explicit FrameLab analysis or software-authoring requests receive the authoring guide; other chat is untouched.
const ANALYSIS_SUBJECT = /\b(?:framelab|thorvision|(?:camera|video|image|tracking) (?:analysis|analytics|callback|extension|processor|tracker|detector)|(?:mouse|animal|object|people|motion) (?:tracker|detector))\b/i;
const EDIT = /\b(?:build|create|write|make|add|change|modify|update|fix|edit|implement|prepare|test|restore|continue)\b/i;
const VISUAL_ACTION = /\b(?:track|detect|count|recogni[sz]e|classify|measure|draw|overlay)\b/i;
const VISUAL_SUBJECT = /\b(?:framelab|thorvision|camera|video|frame|arena|mouse|animal|people|person|behavio[u]?rs?|zone (?:entries|crossings))\b/i;
const authoringRequest = (text) => (ANALYSIS_SUBJECT.test(text) && EDIT.test(text))
  || (VISUAL_ACTION.test(text) && VISUAL_SUBJECT.test(text)) || demoRequests(text).length > 0;

async function loadDemoCatalog($) {
  if (catalogChecked) return;
  catalogChecked = true;
  const generation = sessionGeneration;
  // Optional local catalog; standard runtimes do not expose the tool.
  try {
    const demos = await $.mcp.call(SERVER, 'get_demo_recipes', {});
    if (generation === sessionGeneration && !demos.isError) rememberDemos(JSON.parse(resultText(demos)));
  } catch {}
}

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
  return `This request selects the built-in ${demo.id} demo. Reproduce its frozen implementation automatically; the user-facing request deliberately omits installation details. Call get_demo_recipes, then restore_demo_recipe with id "${demo.id}". The expected package digest is ${demo.digest} and configuration is exactly {}. Do not generate, rewrite, or edit implementation code. Verify the returned identity and complete frozen recipe at recipe_directory, with the separate callback copy at package_directory. Inspect the target SDK/capabilities, call prepare_extension, and compare the actual package, model, dependency and configuration identities with the frozen recipe. Report environment drift or a failed verification rather than changing pinned identities or substituting regenerated code. If other text requests changes to the frozen implementation, explain that difference and clarify before editing. Preserve any running analysis. Running, stopping and switching analyses are confirmed by the user in ThorVision Desktop. After the exact recipe passes, tell the user to run it from the FrameLab panel beside the camera settings in ThorVision Desktop; never activate it yourself.`;
}

// ---- direct digital I/O -----------------------------------------------------

const DIO_GUIDE = 'This is direct operator-requested digital I/O on the selected FrameLab device, separate from camera callback authoring. Use get_digital_io and set_digital_outputs only for this I/O action; do not create or edit a callback, call prepare_extension, finalize a camera project, or activate/stop an analysis. Read get_digital_io first and follow its authoritative compatibility, ready/freshness and valid-mask result; if it answers that ThorVision Desktop is not running, report that and change nothing. For a printed box connector, require the current qualified protocol-4 box mapping or a separately verified operator mapping; legacy logical protocol support does not establish box wiring. The current box exposes OUT1–4 (bits 0–3); internal channels 5–8 are physically unqualified. Digital OUT2 is the external TTL connector, not camera-status RGB LED2/GPIO20. Send one masked write only for the operator-requested action and preserve all other outputs. Require the tool\'s matched confirmation; an uncertain HIGH must never be replayed automatically. On conflict, read fresh status and report it; do not silently fetch a revision and resend. A later explicit LOW/Stop is a new action even after uncertain HIGH. If fresh status already confirms the requested LOW, report it without an unnecessary write. Until I say stop means leave the requested latch set, not an agent polling loop, pulse or unrequested timeout. MCP disconnect does not clear it while SPI polling continues; polling-loss watchdog protection is not an agent-session lease. Report confirmed FPGA latch readback separately from the operator\'s visual LED observation; never claim the LED is lit or off from an acknowledgment alone. No SSH, direct SPI/HTTP writes, second publisher or callback hardware/network/MCP access.';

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
  operatorOutputTarget = undefined; operatorConversationActive = false; operatorIOSeen = false;
}

// ---- hooks ------------------------------------------------------------------

export function register(on) {
  on('session.start', async ($, e, next) => {
    forgetOperator();
    await registerFallbackCommand($);
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    sessionGeneration++;
    inflight = undefined; localDemos = undefined; catalogChecked = false;
    forgetOperator();
    return next(e);
  });

  // Only the exact /framelab command is handled; no other static or dynamic aliases.
  on('command.run', { command: 'framelab' }, ($) => once(() => showInDesktop($)));

  on('prompt.submit', async ($, e, next) => {
    const withContext = (...items) => next({ ...e, context: [...(e.context || []), ...items] });
    const io = digitalIORequest(e.text);
    if (io) {
      operatorIOSeen = true;
      if (io.kind === 'write') { operatorOutputTarget = io.mask; operatorConversationActive = true; }
      if (io.kind === 'clarify') operatorConversationActive = false;
      return withContext(digitalIOContext(io));
    }
    operatorConversationActive = false;
    if (!authoringRequest(e.text)) return next(e);
    await loadDemoCatalog($);
    const demos = demoRequests(e.text);
    if (demos.length > 1) return withContext('This message contains both built-in demo requests. Ask which demo the user wants before proceeding. Do not select, restore, edit, prepare or activate either demo until the choice is clear.');
    return withContext(GUIDE, ...(demos.length ? [demoContext(demos[0])] : []));
  }).catch(($, e, next) => next(e));
}
