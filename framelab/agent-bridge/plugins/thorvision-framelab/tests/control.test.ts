import { expect, mock, test, type TestBody } from 'claude-code/testing';
import { register } from '../hooks/register.js';

const digest = 'a'.repeat(64);
const TOKEN = 'session-secret-token';
const CONNECTION = { api: 'http://127.0.0.1:1234', url: 'http://localhost:1234/#' + TOKEN, token: TOKEN };
const IMPLICIT_DEMOS = { schema: 'framelab.demo-catalog/1', options: [
  { id: 'person-detector', label: 'Person detector',
    digest: '3f9efcf3af48e9163c79383be646a0ff08c7dc1f472b66ace16e46825241b671',
    prompt: 'Detect people in the camera view. Draw a box around each person and show the current count.' },
  { id: 'three-zone-entries', label: 'Three-zone entries',
    digest: '899455ad03397c276760f984a5721ae25c4d1ce9c1a1a600faf1ea4376f36374',
    prompt: 'Count people entering the left, centre and right thirds of the camera view. Show the three zones and their entry totals.' },
] };
const PANE = { plugin: 'framelab', component: 'Pane', requestId: 'framelab',
  viewport: { columns: 100, rows: 40 }, props: { title: 'ThorVision FrameLab', isFocused: true,
    bodyColumns: 80, placement: 'inline', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as const;
const COMMAND = { command: 'framelab', args: '', origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 } } as const;

function stub(on: Parameters<TestBody>[1], { beginError = '', requests = [], demoCatalog, mcpTools = [], panelConnection,
  mcpGate, mcpError, openedPanes, submitted, onOpen, httpFixture, listError = false, listed = [] }: {
  httpFixture?: (path: string, body: any) => object | Promise<object | undefined> | undefined;
  beginError?: string; requests?: { path: string; body: unknown }[]; demoCatalog?: object; mcpTools?: string[];
  panelConnection?: () => object; mcpGate?: () => Promise<void>; mcpError?: () => string;
  openedPanes?: { id: string; title?: string; focus?: boolean }[]; submitted?: string[]; onOpen?: () => void;
  listError?: boolean; listed?: { name: string; description: string; source: string }[];
} = {}) {
  const calls: string[] = [];
  on('command.list', () => { if (listError) throw new Error('command list unavailable'); return { value: listed }; });
  on('mcp.call', async ($, e) => {
    expect(e.server).toBe('plugin:framelab:framelab');
    mcpTools.push(e.tool);
    if (e.tool === 'get_demo_recipes') return { value: demoCatalog
      ? { isError: false, content: [{ type: 'text', text: JSON.stringify(demoCatalog) }] }
      : { isError: true, content: [{ type: 'text', text: 'Unknown tool: get_demo_recipes' }] } };
    if (mcpGate) await mcpGate();
    const error = mcpError?.();
    if (error) return { value: { isError: true, content: [{ type: 'text', text: error }] } };
    return { value: { isError: false, content: [{ type: 'text', text: JSON.stringify(panelConnection?.() || CONNECTION) }] } };
  });
  on('http.fetch', async ($, e) => {
    const path = e.url.split('/api/')[1]!; calls.push(path);
    const body = typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined;
    requests.push({ path, body });
    if (path === 'authoring/begin' && beginError)
      return { value: { ok: false, status: 409, headers: {}, text: JSON.stringify({ error: beginError }) } };
    const data = await httpFixture?.(path, body) || (path === 'panel/status'
      ? { cameras: [{ id: 'cam-a', name: 'Overhead', capture: { state: 'live', choices: [] } }],
          slots: ['cam-a', null] }
      : path === 'profiles' ? { profiles: [], cameras: [], busy: false }
      : path === 'status' ? { cameras: [{ id: 'cam-a', name: 'Overhead', discovered: true }],
          camera: 'cam-a', state: { cameras: {} }, packages: [] }
      : path === 'panel/frames' ? { frames: { 'cam-a': { camera: 'cam-a', width: 200, height: 100,
          receivedAt: Date.now(), jpeg: '/9j/2Q==', kind: 'raw' } } } : { ok: true });
    return { value: { ok: true, status: 200, headers: {}, text: JSON.stringify(data) } };
  });
  on('ui.open', ($, e) => { onOpen?.(); openedPanes?.push({ id: e.id, title: e.title, focus: e.focus }); return { value: { isPlaced: true } }; });
  on('ui.close', () => ({ value: undefined }));
  on('prompt.submit', ($, e) => { submitted?.push(e.text); return { text: e.text, context: e.context }; });
  on('turn.complete', () => ({ text: '' }));
  return calls;
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const gate = () => { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; };
const workspaceLink = async (ui: any) => (await ui.findAll({ type: 'Link' })).find((node: any) => node.props.label === 'Open camera workspace');

test('the native prompt is shared between Analysis Profiles and the collapsed Camera Grid section', async ($, on) => {
  const clock = mock.clock(on);
  const requests: { path: string; body: any }[] = [];
  let selected = '';
  const cameras = ['cam-a', 'cam-b'].map(id => ({ id, name: id, discovered: true,
    capture: { state: 'live', choices: [] } }));
  stub(on, { requests, httpFixture: (path, body) => {
    if (path === 'panel/status') return { cameras, slots: ['cam-a', 'cam-b'], analysisCamera: selected || null,
      readiness: { timeStatus: 'synchronized', message: '2 analysis slots · Device time synchronized', warning: null } };
    if (path === 'camera') { selected = body.camera; return { camera: selected }; }
    if (path === 'status') return { camera: selected, cameras, state: { cameras: {} }, packages: [] };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  expect((await ui.find({ type: 'Button', key: 'open-analysis-prompt' }))?.props.label).toContain('Show analysis prompts');
  expect(await ui.find({ type: 'Text', text: '2 of 2 previews' })).toBeUndefined();
  expect(await ui.find({ type: 'Text', text: '2 analysis slots · Device time synchronized' })).toBeUndefined();
  expect(await ui.find({ type: 'Select', key: 'panel-analysis-camera' })).toBeUndefined();
  await ui.press({ key: 'analysis-profiles-tab' });
  expect(await ui.find({ type: 'Button', key: 'profile-troubleshooting' })).toBeUndefined();
  expect(await ui.find({ type: 'Button', key: 'profile-recovery-tools' })).toBeUndefined();
  await ui.press({ key: 'example-Count zone entries' });
  expect(await ui.find({ type: 'Button', key: 'send-draft-to-agent' })).toBeUndefined();
  await ui.select({ key: 'panel-analysis-camera', value: 'cam-b' });
  expect(selected).toBe('cam-b');
  await ui.press({ key: 'camera-grid-tab' });
  await ui.press({ key: 'open-analysis-prompt' });
  expect((await ui.find({ type: 'Button', key: 'collapse-analysis-prompt' }))?.props.label).toContain('Hide analysis prompts');
  expect((await ui.find({ type: 'Select', key: 'panel-analysis-camera' }))?.props.value).toBe('cam-b');
  expect((await ui.find({ type: 'Button', key: 'send-draft-to-agent' }))?.props.label).toContain('cam-b');
  const prompt = await $.prompt.submit({ text: 'Track the mouse in the arena.', wait: false, origin: { kind: 'composer' } });
  expect(prompt.context?.join('\n')).toContain('FrameLab authoring');
  expect(requests.filter(r => r.path === 'camera').map(r => r.body)).toEqual([{ camera: 'cam-b' }]);
  expect(requests.some(r => ['execute', 'panel/select', 'panel/format'].includes(r.path))).toBe(false);
  await ui.unmount();
});

// ---- launcher ---------------------------------------------------------------

test('native template reuse keeps the draft and displays the original submitted version prompt separately', async ($, on) => {
  const clock = mock.clock(on), oldText = 'Measure displacement.\n\nUse millimeters.', legacy = 'c'.repeat(64);
  const templates = [{ id: 'template-id', name: 'Displacement', text: 'Measure distance in centimetres.', revision: 2 }];
  const profiles = [
    { number: 1, digest, name: 'Displacement', version: '1.0.0', sourcePrompt: { text: oldText, origin: 'bridge' } },
    { number: 2, digest: legacy, name: 'Old analysis', version: '0.9.0', sourcePrompt: null },
  ];
  stub(on, { httpFixture: path => {
    if (path === 'profiles') return { profiles, cameras: [] };
    if (path === 'prompt-templates') return { templates };
    if (path === 'panel/status') return { cameras: [{ id: 'cam-a', name: 'Overhead', capture: { state: 'live' } }],
      analysisCamera: 'cam-a', slots: ['cam-a', null] };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  await ui.press({ key: 'analysis-profiles-tab' });
  await ui.press({ key: 'open-my-templates' });
  await ui.select({ key: 'saved-prompt-template', value: templates[0].id });
  expect(await ui.find({ type: 'Text', text: templates[0].text })).toBeDefined();
  const manage = (await ui.findAll({ type: 'Link' })).find(node => node.props.label === 'Manage templates');
  expect(manage?.props.href).toBe('http://localhost:1234/?templates=1#' + TOKEN);
  await ui.press({ key: 'prompt-profile-' + digest });
  expect(await ui.find({ type: 'Text', text: oldText })).toBeDefined();
  await ui.press({ key: 'reuse-profile-prompt-' + digest });
  expect(await ui.find({ type: 'Text', text: oldText })).toBeDefined();
  expect(await ui.find({ type: 'Text', text: templates[0].text })).toBeUndefined();
  await ui.press({ key: 'prompt-profile-' + legacy });
  expect(await ui.find({ type: 'Text', text: 'No prompt recorded for this version.' })).toBeDefined();
  await ui.unmount();
});

test('region links open the editor for the exact camera when two cameras share a name', async ($, on) => {
  const clock = mock.clock(on);
  const cameras = ['arena/a #1', 'arena/b &2'].map((id, index) => ({
    id, name: 'Arena', capture: { state: 'live', choices: [] },
    region: index ? { kind: 'polygon', source: [640, 480], points: [[0, 0], [1, 0], [0, 1]] } : null,
  }));
  let source = [640, 480];
  stub(on, { httpFixture: path => {
    if (path === 'panel/status') return { cameras, slots: cameras.map(camera => camera.id) };
    if (path === 'panel/frames') return { frames: Object.fromEntries(cameras.map(({ id }) => [id,
      { camera: id, width: 160, height: 120, source, receivedAt: Date.now(), jpeg: '/9j/2Q==', kind: 'raw' }])) };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  const links = await ui.findAll({ type: 'Link' });
  expect(links.map(link => link.props.label)).toContain('Draw area');
  for (const [slot, label] of ['Draw area', 'Edit area'].entries()) {
    const link = links.find(candidate => candidate.props.label === label);
    expect(link?.props.label).toBe(label);
    expect(link?.props.href).toBe('http://localhost:1234/?region=' + encodeURIComponent(cameras[slot].id) + '#' + TOKEN);
  }
  const previews = async () => (await ui.findAll({ type: 'Svg' })).filter(node => node.props.alt === 'Live video from Arena')
    .map(node => String(node.props.source));
  const images = await previews();
  expect(images.length).toBe(2);
  expect(images.filter(svg => svg.includes('points="0.00,0.00 160.00,0.00 0.00,120.00"')).length).toBe(1);
  source = [1280, 720];
  await clock.advance(2000);
  expect((await previews()).length).toBe(2);
  expect((await previews()).some(svg => svg.includes('<polygon'))).toBe(false);
  await ui.unmount();
});

test('native area zoom crops full-image coordinates, stays local to its camera, and survives Focus', async ($, on) => {
  const clock = mock.clock(on);
  const source = [800, 400];
  let rectangle: { kind: string; source: number[]; points: number[][] } | null =
    { kind: 'polygon', source, points: [[0.25, 0.25], [0.75, 0.25], [0.75, 0.5], [0.25, 0.5]] };
  const circle = { kind: 'circle', source, center: [0.5, 0.5], radiusX: 0.125, radiusY: 0.25 };
  let frameSource = source;
  const calls = stub(on, { httpFixture: (path, body) => {
    if (path === 'panel/status') return { slots: ['a', 'b'], analysisCamera: 'b', cameras: [
      { id: 'a', name: 'Top', region: rectangle, capture: { state: 'live' } },
      { id: 'b', name: 'Side', region: circle, capture: { state: 'live' } },
    ] };
    if (path === 'panel/frames') return { frames: Object.fromEntries(body.visible.map((id: string) => [id, {
      camera: id, kind: id === 'a' ? 'raw' : 'processed', source: frameSource, jpeg: '/9j/2Q==',
      width: 200, height: 100, receivedAt: Date.now(),
    }])) };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  const svg = async (camera: string) => String((await ui.findAll({type: 'Svg'}))
    .find(node => node.props.alt === 'Live video from ' + camera)?.props.source);
  const label = async (slot: number) => (await ui.find({type: 'Button', key: 'panel-area-zoom-' + slot}))?.props.label;
  const toggle = (slot: number) => ui.press({key:'panel-area-zoom-' + slot});
  expect(await label(0)).toBe('Zoom to area');
  expect(await label(1)).toBe('Zoom to area');
  const before = calls.length;
  await toggle(0);
  expect(await label(0)).toBe('Full frame');
  expect(await svg('Top')).toContain('viewBox="50 25 100 25"');
  expect(await svg('Top')).toContain('clip-path="url(#area-0)"');
  expect(await svg('Top')).toContain('width="200" height="100" preserveAspectRatio="xMidYMid meet"');
  expect(await svg('Top')).toContain('50.00,25.00 150.00,25.00 150.00,50.00 50.00,50.00');
  expect(await svg('Side')).toContain('viewBox="0 0 200 100"');
  await ui.press({key:'panel-focus-0'});
  expect(await svg('Top')).toContain('viewBox="50 25 100 25"');
  await ui.press({key:'panel-back-grid'});
  await toggle(1);
  expect(await svg('Side')).toContain('viewBox="75 25 50 50"');
  expect(await svg('Side')).toContain('<ellipse cx="100" cy="50" rx="25" ry="25"');
  await toggle(0);
  expect(await svg('Top')).toContain('viewBox="0 0 200 100"');
  expect(await svg('Top')).not.toContain('<clipPath');
  expect(await label(1)).toBe('Full frame');
  expect(calls.slice(before).filter(path => !['panel/frames','panel/status','profiles'].includes(path))).toEqual([]);
  await toggle(0);
  rectangle = null;
  await clock.advance(2000);
  expect(await label(0)).toBeUndefined();
  expect(await svg('Top')).toContain('viewBox="0 0 200 100"');
  frameSource = [640, 480];
  await clock.advance(2000);
  expect(await label(1)).toBeUndefined();
  expect(await svg('Side')).not.toContain('<ellipse');
  frameSource = source;
  await clock.advance(2000);
  expect(await label(1)).toBe('Zoom to area');
  await ui.unmount();
});

for (const surface of ['desktop', 'terminal'] as const) {
  test(`/framelab on ${surface} opens the correct native surface with one web link and no model turn`, async ($, on) => {
    const clock = mock.clock(on);
    const mcp = gate();
    const requests: { path: string; body: unknown }[] = [];
    const openedPanes: { id: string; title?: string; focus?: boolean }[] = [], submitted: string[] = [], mcpTools: string[] = [];
    stub(on, { requests, openedPanes, submitted, mcpTools, mcpGate: () => mcp.wait });
    const run = $.command.run(COMMAND);
    for (let i = 0; i < 50 && !openedPanes.length; i++) await tick();
    expect(openedPanes).toEqual([{ id: 'framelab', title: 'ThorVision FrameLab', focus: true }]);
    const connecting = await $.ui.mount({ ...PANE, surface });
    expect(await connecting.find({ type: 'Text', text: 'Connecting…' })).toBeDefined();
    expect(await workspaceLink(connecting)).toBeUndefined();
    await connecting.unmount();
    mcp.open();
    const result = await run;
    const ui = await $.ui.mount({ ...PANE, surface });
    const link = await workspaceLink(ui);
    expect(link?.props.href).toBe(CONNECTION.url);
    expect(await ui.find({ type: 'Text', text: 'Connecting…' })).toBeUndefined();
    // The terminal never subscribes to frames. Desktop paints the camera in the pane.
    await ui.redraw({ ...PANE.props, bodyColumns: 40 });
    await clock.advance(1000);
    if (surface === 'desktop') {
      expect(requests.some(entry => entry.path === 'panel/frames')).toBe(true);
      expect(await ui.find({ type: 'Button', label: 'Analysis Profiles' })).toBeDefined();
      const frame = await ui.find({ type: 'Box', key: 'framelab-body' });
      expect(frame?.props.backgroundColor).toBe('clawd_background');
      expect((await ui.find({ type: 'Text', text: 'Camera Grid' }))?.props.color).toBe('text');
      expect((await ui.find({ type: 'Button', label: 'Analysis Profiles' }))?.props.variant).toBe('secondary');
      expect((await ui.findAll({ type: 'Svg' })).some(node => node.props.alt === 'Live video from Overhead')).toBe(true);
      expect(requests.every(r => ['panel/status', 'status', 'panel/frames', 'panel/release', 'profiles'].includes(r.path))).toBe(true);
    } else {
      expect(requests).toEqual([]);
      expect((await ui.findAll({ type: 'Svg' })).length).toBe(0);
    }
    expect(mcpTools).toEqual(['open_control_panel']);
    expect(submitted).toEqual([]);
    expect(JSON.stringify(result ?? {})).not.toMatch(/http|token|secret/);
    await ui.unmount();
  });
}

test('Desktop can render its native shell and browser link before camera discovery completes', async ($, on) => {
  mock.clock(on);
  const discovery = gate();
  const requests: { path: string; body: unknown }[] = [];
  stub(on, { requests, httpFixture: async path => {
    if (path === 'panel/status') { await discovery.wait; return { slots: [], cameras: [] }; }
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  expect((await workspaceLink(ui))?.props.href).toBe(CONNECTION.url);
  expect(await ui.find({ type: 'Text', text: 'Connecting…' })).toBeDefined();
  expect(requests.map(r => r.path)).toEqual(['panel/status']);
  discovery.open();
  await tick();
  await ui.unmount();
});

test('native tiles handle large profile catalogs and only execute a confirmed camera review', async ($, on) => {
  const clock = mock.clock(on);
  const profiles = Array.from({ length: 95 }, (_, i) => ({ digest: i.toString(16).padStart(64, '0'), ready: true,
    number: i + 1, name: 'Analysis ' + i, version: '1.0.0' }));
  const camera = { id: 'cam-a', name: 'Overhead', discovered: true, capture: { state: 'live', choices: [] } };
  const requests: { path: string; body: unknown }[] = [];
  stub(on, { requests, httpFixture: (path, body) => {
    if (path === 'profiles') return { profiles, cameras: [camera], busy: false };
    if (path === 'panel/analysis/review') return { id: 'review-id', ...body };
    if (path === 'cleanup/review') return { id: 'cleanup-id', action: 'cleanup', plan: { packages: body.digests, blocked: [] } };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  expect(await ui.find({ type: 'Select', key: 'tested-profile-cam-a-group' })).toBeDefined();
  await ui.select({ key: 'tested-profile-cam-a', value: profiles[1].digest });
  await ui.press({ key: 'review-run-cam-a' });
  expect(requests.filter(r => r.path === 'panel/analysis/review').map(r => r.body)).toEqual([
    { action: 'apply', camera: 'cam-a', digest: profiles[1].digest },
  ]);
  expect(requests.some(r => r.path === 'execute')).toBe(false);
  await ui.press({ key: 'profile-confirm-review' });
  expect(requests.filter(r => r.path === 'execute').map(r => r.body)).toEqual([{ id: 'review-id' }]);
  await ui.press({ key: 'analysis-profiles-tab' });
  await ui.press({ key: 'delete-profile-' + profiles[1].digest });
  expect(requests.filter(r => r.path === 'execute').length).toBe(1);
  await ui.press({ key: 'profile-confirm-review' });
  expect(requests.filter(r => r.path === 'execute').map(r => r.body)).toEqual([{ id: 'review-id' }, { id: 'cleanup-id' }]);
  expect(requests.some(r => r.path === 'camera')).toBe(false);
  await ui.unmount();
});

test('reviews the loss of a rollback reference and allows explicit deletion', async ($, on) => {
  const clock = mock.clock(on);
  const requests: { path: string; body: unknown }[] = [];
  stub(on, { requests, httpFixture: path => {
    if (path === 'profiles') return { profiles: [{ digest, number: 1, name: 'Tracking', ready: true }], cameras: [], busy: false };
    if (path === 'cleanup/review') return { id: 'cleanup-id', action: 'cleanup', plan: { packages: [digest],
      blocked: [], rollback_references: [{ camera: 'offline-camera', digest }] } };
  } });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await clock.advance(2000);
  await ui.press({ key: 'analysis-profiles-tab' });
  await ui.press({ key: 'delete-profile-' + digest });
  expect(await ui.find({ type: 'Text', text: 'After deletion, 1 camera can no longer roll back to this version.' })).toBeDefined();
  expect(requests.some(r => r.path === 'execute')).toBe(false);
  await ui.press({ key: 'profile-confirm-review' });
  expect(requests.filter(r => r.path === 'execute').map(r => r.body)).toEqual([{ id: 'cleanup-id' }]);
  await ui.unmount();
});

for (const assigned of [false, true]) {
  test('shows rollback protection in the native deletion review with assigned=' + assigned, async ($, on) => {
    const clock = mock.clock(on);
    const requests: { path: string; body: unknown }[] = [];
    const reasons = assigned ? ['active', 'previous'] : ['previous'];
    stub(on, { requests, httpFixture: path => {
      if (path === 'profiles') return { profiles: [{ digest, number: 1, name: 'Tracking', ready: true }],
        cameras: assigned ? [{ id: 'cam-a', name: 'Overhead', discovered: true, digest }] : [], busy: false };
      if (path === 'cleanup/review') return { id: 'cleanup-id', action: 'cleanup', plan: { packages: [digest],
        blocked: [{ digest, reasons }, { digest: '', reasons: ['wait for preparation and testing jobs to finish'] }] } };
    } });
    await $.command.run(COMMAND);
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
    await clock.advance(2000);
    await ui.press({ key: 'analysis-profiles-tab' });
    await ui.press({ key: 'delete-profile-' + digest });
    expect(await ui.find({ type: 'Text', text: 'This version is retained for rollback.' })).toBeDefined();
    expect(await ui.find({ type: 'Text', text: 'wait for preparation and testing jobs to finish' })).toBeDefined();
    if (assigned) expect(await ui.find({ type: 'Text', text: 'This version is assigned to Overhead.' })).toBeDefined();
    expect(await ui.find({ type: 'Button', key: 'profile-confirm-review' })).toBeUndefined();
    await ui.press({ key: 'profile-cancel-review' });
    expect(requests.filter(r => r.path === 'cleanup/review').map(r => r.body)).toEqual([{ digests: [digest] }]);
    expect(requests.some(r => r.path === 'execute')).toBe(false);
    await ui.unmount();
  });
}

test('repeated /framelab joins an in-flight launch, then focuses and reuses the same pane', async ($, on) => {
  mock.clock(on);
  const mcp = gate();
  const openedPanes: { id: string; title?: string; focus?: boolean }[] = [], mcpTools: string[] = [];
  stub(on, { openedPanes, mcpTools, mcpGate: () => mcp.wait });
  const first = $.command.run(COMMAND), second = $.command.run(COMMAND);
  for (let i = 0; i < 50 && !openedPanes.length; i++) await tick();
  mcp.open();
  await Promise.all([first, second]);
  expect(openedPanes.length).toBe(1);
  expect(mcpTools).toEqual(['open_control_panel']);
  await $.command.run(COMMAND);
  expect(openedPanes.map(pane => pane.id)).toEqual(['framelab', 'framelab']);
  expect(openedPanes.every(pane => pane.focus === true)).toBe(true);
  expect(mcpTools).toEqual(['open_control_panel']);
});

test('a late reply to a closed pane cannot replace a newer session link', async () => {
  // The testing API can unmount a rendering but cannot emit the Desktop user's ui.close event.
  const hooks = new Map<string, Function>();
  register((name: string, ...args: any[]) => {
    const match = args.length === 2 ? args[0].command || args[0].component : '';
    hooks.set(name + ':' + match, args.at(-1));
    return { catch() {} };
  });
  const old = gate();
  const replacement = { api: 'http://127.0.0.1:4321', url: 'http://localhost:4321/#new-session', token: 'new-session' };
  let calls = 0;
  const elements = { Box: (p: any) => p, Text: (p: any) => p, Link: (p: any) => p };
  const host = { ui: { open() {}, invalidate() {}, resolve: () => elements }, mcp: { async call() {
    const initial = ++calls === 1;
    if (initial) await old.wait;
    return { content: [{ type: 'text', text: JSON.stringify(initial ? CONNECTION : replacement) }] };
  } } };
  const open = () => hooks.get('command.run:framelab')!(host);
  const first = open();
  await tick();
  await hooks.get('ui.close:')!(host, { id: 'framelab', origin: { kind: 'person' } }, () => {});
  await open();
  old.open();
  await first;
  const view = await hooks.get('ui.render:Pane')!(host, { requestId: 'framelab', surface: 'desktop' });
  expect(view.children[0].href).toBe(replacement.url);
  expect(calls).toBe(2);
});

test('a panel URL with an unexpected origin or port is never rendered as a link', async ($, on) => {
  stub(on, { panelConnection: () => ({ ...CONNECTION, url: 'http://localhost:6789/#' + TOKEN }) });
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  expect(await workspaceLink(ui)).toBeUndefined();
  expect(await ui.find({ type: 'Button', label: 'Retry' })).toBeDefined();
  await ui.unmount();
});

test('a link failure is truthful without a token or URL, and Try again recovers', async ($, on) => {
  mock.clock(on);
  let failure = `open_control_panel refused: bridge at ${CONNECTION.url} rejected token=${TOKEN}`;
  const submitted: string[] = [], requests: { path: string; body: unknown }[] = [];
  stub(on, { submitted, requests, mcpError: () => failure });
  const result = await $.command.run(COMMAND);
  expect(JSON.stringify(result ?? {})).not.toMatch(/http|secret/);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  expect(await ui.find({ type: 'Text', text: 'Could not get the camera workspace link' })).toBeDefined();
  const drawn = JSON.stringify(await ui.drawn());
  expect(drawn).toContain('open_control_panel refused');
  expect(drawn).not.toContain(TOKEN);
  expect(drawn).not.toContain('localhost:1234');
  expect(await workspaceLink(ui)).toBeUndefined();
  failure = '';
  await ui.press({ key: 'retry' });
  expect((await workspaceLink(ui))?.props.href).toBe(CONNECTION.url);
  expect(submitted).toEqual([]);
  expect(requests.some(entry => entry.path === 'panel/status')).toBe(true);
  await ui.unmount();
});

test('a pane that cannot open reports it in chat without a link, and a later /framelab recovers', async ($, on) => {
  mock.clock(on);
  let opens = 0;
  const openedPanes: { id: string }[] = [];
  stub(on, { openedPanes, onOpen() { if (++opens === 1) throw new Error('Pane unavailable'); } });
  const failed = await $.command.run(COMMAND);
  expect(JSON.stringify(failed)).toContain('could not open its pane');
  expect(JSON.stringify(failed)).not.toContain('http');
  await $.command.run(COMMAND);
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  expect((await workspaceLink(ui))?.props.href).toBe(CONNECTION.url);
  await ui.unmount();
});

for (const command of ['framelab:sidebar', 'framelab:start', 'start-framelab', 'close-framelab', 'framelab:close-framelab']) {
  test(`/${command} is not a launcher command`, async ($, on) => {
    const openedPanes: { id: string }[] = [], mcpTools: string[] = [];
    stub(on, { openedPanes, mcpTools });
    await Promise.resolve($.command.run({ ...COMMAND, command })).catch(() => {});
    expect(openedPanes).toEqual([]);
    expect(mcpTools).toEqual([]);
  });
}

for (const [name, options, expected] of [
  ['a plugin-only install registers only the bare framelab fallback', {}, ['framelab']],
  ['an installer-supplied bare framelab skill is not registered again', { listed: [{ name: 'framelab', description: 'FrameLab', source: 'user' }] }, []],
  ['an unreadable command list registers nothing', { listError: true }, []],
] as const) {
  test(name, async ($, on) => {
    const calls = stub(on, options);
    const commands: { name: string; immediate?: boolean }[] = [];
    on('command.register', ($, command) => { commands.push(command); return { value: { command: command.name } }; });
    on('session.start', ($, event) => ({ cwd: event.cwd }));
    await $.session.start({ cwd: 'C:/FrameLab', surface: 'desktop', isInteractive: true });
    expect(commands.map(command => command.name)).toEqual(expected);
    expect(commands.every(command => command.immediate === true)).toBe(true);
    expect(calls).toEqual([]);
  });
}

test('a refused fallback registration does not abort session start', async ($, on) => {
  stub(on);
  on('command.register', () => { throw new Error('Command already exists: framelab'); });
  on('session.start', ($, event) => ({ cwd: event.cwd }));
  await $.session.start({ cwd: 'C:/FrameLab', surface: 'desktop', isInteractive: true });
});

// ---- chat routing: no sticky mode ----------------------------------------------

test('opening and dismissing the launcher leaves ordinary chat untouched', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools });
  await $.command.run(COMMAND);
  calls.length = 0; mcpTools.length = 0;
  for (const text of ['Review my code', 'Why is output 2 different from output 1 in my test?', 'Stop']) {
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context).toBeUndefined();
  }
  expect(calls).toEqual([]);
  expect(mcpTools).toEqual([]);
});

test('an unrelated mouse, video, analysis or recording request does not take a camera authoring lock', async ($, on) => {
  const requests: string[] = [];
  const calls = stub(on, { mcpTools: requests });
  for (const text of ['Change my mouse sensitivity', 'Make a birthday video', 'Write up the market analysis', 'Stop camera recording']) {
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.context).toBeUndefined();
  }
  expect(calls).toEqual([]);
  expect(requests).toEqual([]);
});

test('the three web starter intents reach camera authoring without opening the sidebar', async ($, on) => {
  const calls = stub(on);
  for (const text of ['Track the mouse in the arena.', 'Recognise when the mouse is grooming or rearing.',
    'Count how often the mouse enters a zone.']) {
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.context?.join('')).toContain('prepare_extension');
    await $.turn.complete({ turnId: text, answer: '', durationMs: 1, isAborted: false, reason: 'answer' });
  }
  expect(calls).toEqual(['authoring/begin', 'authoring/finish', 'authoring/begin', 'authoring/finish', 'authoring/begin', 'authoring/finish']);
});

test('installing the plugin does not intercept unrelated conversations', async ($, on) => {
  const calls = stub(on);
  const result = await $.prompt.submit({ text: 'Review my code', wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe('Review my code');
  expect(result.context).toBeUndefined();
  expect(calls).toEqual([]);
});

test('an explicit camera analysis request takes the authoring lock and completes its lifecycle without the pane', async ($, on) => {
  const calls = stub(on);
  const result = await $.prompt.submit({ text: 'Track people in the camera view', wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe('Track people in the camera view');
  expect(result.context?.join('')).toContain('prepare_extension');
  expect(result.context?.join('')).not.toContain(TOKEN);
  await $.turn.complete({ turnId: 't', answer: 'Created', durationMs: 10, isAborted: false, reason: 'answer' });
  expect(calls).toEqual(['authoring/begin', 'authoring/finish']);
});

test('ending the session releases an editing window a lost turn left open', async ($, on) => {
  const requests: { path: string; body: unknown }[] = [];
  stub(on, { requests });
  on('session.end', ($, event) => ({ sessionId: event.sessionId }));
  await $.prompt.submit({ text: 'Change the camera analysis to count entries', wait: false, origin: { kind: 'composer' } });
  await $.session.end({ reason: 'exit', sessionId: 'chat' });
  expect(requests.map(request => request.path)).toEqual(['authoring/begin', 'authoring/finish']);
  expect(requests[0]!.body).toEqual({ submitted_prompt: 'Change the camera analysis to count entries' });
  expect(requests[1]!.body).toEqual({ aborted: true });
});

test('an unavailable editing turn still reaches Claude with the reason instead of being dropped', async ($, on) => {
  const calls = stub(on, { beginError: 'A device operation is in progress.' });
  const text = 'Can we continue the camera analysis?';
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('')).toContain('A device operation is in progress.');
  expect(result.context?.join('')).not.toContain('Finish changes with prepare_extension');
  await $.turn.complete({ turnId: 't', answer: 'Waiting', durationMs: 10, isAborted: false, reason: 'answer' });
  expect(calls).not.toContain('authoring/finish');
});

// ---- demos -------------------------------------------------------------------

for (const demo of IMPLICIT_DEMOS.options) {
  test(`the ${demo.id} request stays plain and binds its exact recipe only in hidden context`, async ($, on) => {
    const mcpTools: string[] = [];
    const calls = stub(on, { demoCatalog: IMPLICIT_DEMOS, mcpTools });
    expect(/package|digest|restore_demo_recipe|get_demo_recipes|[a-f0-9]{64}/i.test(demo.prompt)).toBe(false);
    const result = await $.prompt.submit({ text: demo.prompt, context: ['Earlier hidden context.'],
      wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(demo.prompt);
    const hidden = result.context?.join('\n') || '';
    expect(hidden).toContain('Earlier hidden context.');
    expect(hidden).toContain('restore_demo_recipe with id "' + demo.id + '"');
    expect(hidden).toContain(demo.digest);
    expect(hidden).toContain('configuration is exactly {}');
    expect(hidden).toContain('Do not generate, rewrite, or edit implementation code.');
    expect(hidden).toContain('Report environment drift');
    expect(hidden).toContain('never activate it yourself');
    expect(mcpTools).not.toContain('restore_demo_recipe');
    expect(calls).toContain('authoring/begin');
    expect(calls).not.toContain('execute');
  });
}

test('a demo appended to other composer text is recognised as a complete paragraph without rewriting the message', async ($, on) => {
  const demo = IMPLICIT_DEMOS.options[1]!, existing = 'Please keep the current analysis running until I review the result.';
  stub(on, { demoCatalog: IMPLICIT_DEMOS });
  const text = existing + '\n' + demo.prompt;
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('\n')).toContain(demo.digest);
});

test('mentioning a demo request inside another sentence does not silently select its recipe', async ($, on) => {
  stub(on, { demoCatalog: IMPLICIT_DEMOS });
  const text = 'Explain the wording "' + IMPLICIT_DEMOS.options[0]!.prompt + '" without changing anything.';
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('\n').includes('restore_demo_recipe')).toBe(false);
});

test('both demo paragraphs require clarification without picking or starting an editing operation', async ($, on) => {
  const calls = stub(on, { demoCatalog: IMPLICIT_DEMOS });
  const text = IMPLICIT_DEMOS.options.map((item) => item.prompt).join('\n\n');
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('\n')).toContain('Ask which demo the user wants');
  expect(result.context?.join('\n').includes('expected package digest')).toBe(false);
  expect(calls).not.toContain('authoring/begin');
  expect(calls).not.toContain('prepare');
  expect(calls).not.toContain('execute');
});

test('a refused editing operation keeps the plain demo message and does not attach instructions to restore it', async ($, on) => {
  stub(on, { demoCatalog: IMPLICIT_DEMOS, beginError: 'A device operation is in progress.' });
  const text = IMPLICIT_DEMOS.options[0]!.prompt;
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('\n')).toContain('A device operation is in progress.');
  expect(result.context?.join('\n').includes('restore_demo_recipe')).toBe(false);
});

// ---- direct digital I/O ------------------------------------------------------

function expectNoCameraAuthoringOrHookActuation(calls: string[], mcpTools: string[]) {
  for (const path of ['authoring/begin', 'authoring/finish', 'prepare', 'execute']) expect(calls).not.toContain(path);
  expect(mcpTools).not.toContain('get_digital_io');
  expect(mcpTools).not.toContain('set_digital_outputs');
}

test('a direct OUT2 hold request bypasses camera authoring and adds operator guidance without actuating hardware', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools, beginError: 'Camera editing is unavailable.' });
  const text = 'Turn on the LED connected to digital OUT2 until I say stop.';
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  const hidden = result.context?.join('\n') || '';
  expect(hidden).toContain('direct operator-requested digital I/O');
  expect(hidden).toContain('{"mask":2,"values":2}');
  expect(hidden).toContain('preserve all other outputs');
  expect(hidden).toContain('not camera-status RGB LED2/GPIO20');
  expect(hidden).toContain('authoritative compatibility');
  expect(hidden).toContain('uncertain HIGH must never be replayed automatically');
  expect(hidden).toContain('operator\'s visual LED observation');
  expect(hidden.includes('This is a ThorVision FrameLab authoring session')).toBe(false);
  // The stored connection is verified through the session's MCP server before guidance is given.
  expect(mcpTools).toEqual(['open_control_panel']);
  await $.turn.complete({ turnId: 'dio-high', answer: 'Completion is uncertain.', durationMs: 1, isAborted: false, reason: 'answer' });
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

test('an unconfirmed device connection blocks output guidance and asks for clarification', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools, mcpError: () => 'no connected MCP tool' });
  const result = await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  expect(result.context?.join('\n')).toContain('connection could not be confirmed');
  expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

test('Stop clears only the last explicit output target while status reads never retarget it', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools });
  await $.prompt.submit({ text: 'Turn on digital OUT2 until I say stop.', wait: false, origin: { kind: 'composer' } });
  const read = await $.prompt.submit({ text: 'Read digital OUT1 status.', wait: false, origin: { kind: 'composer' } });
  expect(read.context?.join('\n')).toContain('This request is read-only');
  const result = await $.prompt.submit({ text: 'Stop', wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe('Stop');
  const hidden = result.context?.join('\n') || '';
  expect(hidden).toContain('{"mask":2,"values":0}');
  expect(hidden).toContain('only if the conversation still confirms that target');
  expect(hidden).toContain('new action even after uncertain HIGH');
  expect(hidden).toContain('already confirms the requested LOW');
  expect(hidden).toContain('never stop the camera analysis');
  expect(hidden.includes('{"mask":1,')).toBe(false);
  await $.turn.complete({ turnId: 'dio-stop', answer: 'LOW confirmation is required.', durationMs: 1, isAborted: false, reason: 'answer' });
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

test('an explicit OUT2 LOW needs no earlier HIGH and a read alone never authorizes a later inferred target', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools });
  await $.prompt.submit({ text: 'Read digital OUT2 status.', wait: false, origin: { kind: 'composer' } });
  const ambiguous = await $.prompt.submit({ text: 'Turn it off', wait: false, origin: { kind: 'composer' } });
  expect(ambiguous.context?.join('\n')).toContain('No prior explicit digital-output control target is known');
  expect(ambiguous.context?.join('\n').includes('{"mask":2')).toBe(false);
  const low = await $.prompt.submit({ text: 'Turn off the LED connected to digital OUT2.', wait: false, origin: { kind: 'composer' } });
  expect(low.context?.join('\n')).toContain('{"mask":2,"values":0}');
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

test('Stop analysis stays on the camera workflow even after an OUT2 operator request', async ($, on) => {
  const calls = stub(on);
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  const plain = await $.prompt.submit({ text: 'Stop the analysis.', wait: false, origin: { kind: 'composer' } });
  expect((plain.context || []).join('\n').includes('{"mask":')).toBe(false);
  const result = await $.prompt.submit({ text: 'Stop the camera analysis.', wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe('Stop the camera analysis.');
  expect(result.context).toBeUndefined();
  expect(calls).not.toContain('authoring/begin');
  expect(calls).not.toContain('execute');
});

test('a later camera authoring turn makes bare Stop ambiguous rather than clearing an older output target', async ($, on) => {
  const calls = stub(on);
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  await $.prompt.submit({ text: 'Track the animal in the camera view.', wait: false, origin: { kind: 'composer' } });
  const result = await $.prompt.submit({ text: 'Stop', wait: false, origin: { kind: 'composer' } });
  expect(result.context?.join('\n')).toContain('No prior explicit digital-output control target is known');
  expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
  expect(calls).not.toContain('execute');
});

test('a replacement selected MCP connection cannot inherit the old bare Stop target', async ($, on) => {
  let token = 'device-session-one';
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools, panelConnection: () => ({ api: 'http://127.0.0.1:1234',
    url: 'http://localhost:1234/#' + token, token }) });
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  token = 'replacement-device-session';
  const result = await $.prompt.submit({ text: 'Stop', wait: false, origin: { kind: 'composer' } });
  expect(result.context?.join('\n')).toContain('No prior explicit digital-output control target is known');
  expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

test('clearing a DIO-only chat forgets its output target without finalizing a camera project or clearing a latch', async ($, on) => {
  const mcpTools: string[] = [];
  const calls = stub(on, { mcpTools });
  on('session.end', ($, event) => ({ sessionId: event.sessionId }));
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  await $.session.end({ reason: 'clear', sessionId: 'old-chat', resume: { id: 'old-chat' } });
  const result = await $.prompt.submit({ text: 'Turn it off', wait: false, origin: { kind: 'composer' } });
  expect((result.context || []).join('\n').includes('{"mask":')).toBe(false);
  expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
});

for (const text of [
  'Turn on camera-status RGB LED2.', 'Set GPIO20 HIGH.', 'Turn on LED2.',
  'Turn on OUT20.', 'Turn on digital OUT5.', 'Turn on OUT1-4.',
]) {
  test(`an ambiguous or unqualified hardware name does not become an OUT2 write: ${text}`, async ($, on) => {
    const mcpTools: string[] = [];
    const calls = stub(on, { mcpTools });
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
    expect(result.context?.join('\n').includes('digital I/O on the selected')).toBe(false);
    expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
  });
}

for (const text of [
  'When a person enters the centre, turn digital OUT2 HIGH.',
  'Write a callback that sets digital OUT2 HIGH.',
  'Track people and turn digital OUT2 on.',
]) {
  test(`mixed or conditional output automation requires clarification: ${text}`, async ($, on) => {
    const mcpTools: string[] = [];
    const calls = stub(on, { mcpTools });
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context?.join('\n')).toContain('Clarify the independent operator action first');
    expect(result.context?.join('\n')).toContain('Camera callbacks stay isolated');
    expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
    expectNoCameraAuthoringOrHookActuation(calls, mcpTools);
  });
}
