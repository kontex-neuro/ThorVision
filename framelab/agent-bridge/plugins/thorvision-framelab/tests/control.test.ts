import { expect, test, type TestBody } from 'claude-code/testing';
import { register } from '../hooks/register.js';

const IMPLICIT_DEMOS = { schema: 'framelab.demo-catalog/1', options: [
  { id: 'person-detector', label: 'Person detector',
    digest: '3f9efcf3af48e9163c79383be646a0ff08c7dc1f472b66ace16e46825241b671',
    prompt: 'Detect people in the camera view. Draw a box around each person and show the current count.' },
  { id: 'three-zone-entries', label: 'Three-zone entries',
    digest: '899455ad03397c276760f984a5721ae25c4d1ce9c1a1a600faf1ea4376f36374',
    prompt: 'Count people entering the left, centre and right thirds of the camera view. Show the three zones and their entry totals.' },
] };
const COMMAND = { command: 'framelab', args: '', origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 100 } } as const;
const SHOWN = { opened: true, where: 'ThorVision Desktop' };

// The mod has no HTTP client and no pane: every call it makes goes to its own MCP server.
function stub(on: Parameters<TestBody>[1], { demoCatalog, mcpTools = [], mcpError, mcpGate, listError = false, listed = [] }: {
  demoCatalog?: object; mcpTools?: string[]; mcpError?: () => string; mcpGate?: () => Promise<void>;
  listError?: boolean; listed?: { name: string; description: string; source: string }[];
} = {}) {
  const fetched: string[] = [];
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
    return { value: { isError: false, content: [{ type: 'text', text: JSON.stringify(SHOWN) }] } };
  });
  on('http.fetch', async ($, e) => { fetched.push(e.url); return { value: { ok: false, status: 404, headers: {}, text: '{}' } }; });
  on('ui.open', ($, e) => { fetched.push('ui.open:' + e.id); return { value: { isPlaced: true } }; });
  on('prompt.submit', ($, e) => ({ text: e.text, context: e.context }));
  on('turn.complete', () => ({ text: '' }));
  return fetched;
}
const gate = () => { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { wait, open }; };

// ---- /framelab ----------------------------------------------------------------

test('/framelab brings the FrameLab panel forward in ThorVision Desktop without a pane or a link', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
  const result = await $.command.run(COMMAND);
  expect(mcpTools).toEqual(['open_control_panel']);
  expect(result.text).toContain('ThorVision Desktop');
  expect(result.text).toContain('FrameLab tools');
  expect(/https?:\/\//.test(result.text || '')).toBe(false);
  expect(fetched).toEqual([]);
});

test('/framelab reports ThorVision Desktop not running in the tool\'s own words', async ($, on) => {
  const message = 'ThorVision Desktop is not running. Start ThorVision Desktop and connect the device there, then try again.';
  stub(on, { mcpError: () => message });
  const result = await $.command.run(COMMAND);
  expect(result.text).toBe(message);
});

test('/framelab hides a link or token in an error', async ($, on) => {
  stub(on, { mcpError: () => 'failed at http://127.0.0.1:9/x token=secret-value' });
  const result = await $.command.run(COMMAND);
  expect(result.text).toContain('[link hidden]');
  expect(result.text?.includes('secret-value')).toBe(false);
});

test('repeated /framelab joins the request in flight', async ($, on) => {
  const mcpTools: string[] = [];
  const pending = gate();
  stub(on, { mcpTools, mcpGate: () => pending.wait });
  const first = $.command.run(COMMAND), second = $.command.run(COMMAND);
  pending.open();
  await Promise.all([first, second]);
  expect(mcpTools).toEqual(['open_control_panel']);
});

for (const [name, options, expected] of [
  ['a plugin-only install registers only the bare framelab fallback', {}, ['framelab']],
  ['an installer-supplied bare framelab skill is not registered again', { listed: [{ name: 'framelab', description: 'FrameLab', source: 'user' }] }, []],
  ['an unreadable command list registers nothing', { listError: true }, []],
] as const) {
  test(name, async ($, on) => {
    const mcpTools: string[] = [];
    stub(on, { ...options, mcpTools });
    const commands: { name: string; immediate?: boolean }[] = [];
    on('command.register', ($, command) => { commands.push(command); return { value: { command: command.name } }; });
    on('session.start', ($, event) => ({ cwd: event.cwd }));
    await $.session.start({ cwd: 'C:/FrameLab', surface: 'desktop', isInteractive: true });
    expect(commands.map(command => command.name)).toEqual(expected);
    expect(commands.every(command => command.immediate === true)).toBe(true);
    expect(mcpTools).toEqual([]);
  });
}

test('a refused fallback registration does not abort session start', async ($, on) => {
  stub(on);
  on('command.register', () => { throw new Error('Command already exists: framelab'); });
  on('session.start', ($, event) => ({ cwd: event.cwd }));
  await $.session.start({ cwd: 'C:/FrameLab', surface: 'desktop', isInteractive: true });
});

// ---- chat routing --------------------------------------------------------------

test('ordinary chat is untouched', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
  for (const text of ['Review my code', 'Why is output 2 different from output 1 in my test?', 'Stop',
    'Change my mouse sensitivity', 'Make a birthday video', 'Write up the market analysis', 'Stop camera recording']) {
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context).toBeUndefined();
  }
  expect(fetched).toEqual([]);
  expect(mcpTools).toEqual([]);
});

test('camera analysis requests get the authoring guide that points to ThorVision Desktop', async ($, on) => {
  const fetched = stub(on);
  for (const text of ['Track the mouse in the arena.', 'Recognise when the mouse is grooming or rearing.',
    'Count how often the mouse enters a zone.', 'Track people in the camera view']) {
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    const hidden = result.context?.join('') || '';
    expect(hidden).toContain('prepare_extension');
    expect(hidden).toContain('ThorVision Desktop');
    expect(hidden).toContain('Never ask for a device address');
    expect(/browser|\/framelab|Camera Grid/.test(hidden)).toBe(false);
    await $.turn.complete({ turnId: text, answer: '', durationMs: 1, isAborted: false, reason: 'answer' });
  }
  expect(fetched).toEqual([]);
});

// ---- demos -------------------------------------------------------------------

for (const demo of IMPLICIT_DEMOS.options) {
  test(`the ${demo.id} request stays plain and binds its exact recipe only in hidden context`, async ($, on) => {
    const mcpTools: string[] = [];
    stub(on, { demoCatalog: IMPLICIT_DEMOS, mcpTools });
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
    expect(mcpTools).toEqual(['get_demo_recipes']);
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

test('both demo paragraphs require clarification without picking one', async ($, on) => {
  stub(on, { demoCatalog: IMPLICIT_DEMOS });
  const text = IMPLICIT_DEMOS.options.map((item) => item.prompt).join('\n\n');
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  expect(result.context?.join('\n')).toContain('Ask which demo the user wants');
  expect(result.context?.join('\n').includes('expected package digest')).toBe(false);
});

// ---- direct digital I/O ------------------------------------------------------

// The hook only adds guidance: it never calls a device tool or opens the panel for an I/O request.
function expectNoHookActuation(fetched: string[], mcpTools: string[]) {
  expect(fetched).toEqual([]);
  for (const tool of ['get_digital_io', 'set_digital_outputs', 'open_control_panel']) expect(mcpTools).not.toContain(tool);
}

test('a direct OUT2 hold request bypasses camera authoring and adds operator guidance without actuating hardware', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
  const text = 'Turn on the LED connected to digital OUT2 until I say stop.';
  const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe(text);
  const hidden = result.context?.join('\n') || '';
  expect(hidden).toContain('direct operator-requested digital I/O');
  expect(hidden).toContain('{"mask":2,"values":2}');
  expect(hidden).toContain('preserve all other outputs');
  expect(hidden).toContain('not camera-status RGB LED2/GPIO20');
  expect(hidden).toContain('authoritative compatibility');
  expect(hidden).toContain('ThorVision Desktop is not running');
  expect(hidden).toContain('uncertain HIGH must never be replayed automatically');
  expect(hidden).toContain('operator\'s visual LED observation');
  expect(hidden.includes('This is a ThorVision FrameLab authoring session')).toBe(false);
  await $.turn.complete({ turnId: 'dio-high', answer: 'Completion is uncertain.', durationMs: 1, isAborted: false, reason: 'answer' });
  expectNoHookActuation(fetched, mcpTools);
});

test('Stop clears only the last explicit output target while status reads never retarget it', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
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
  expectNoHookActuation(fetched, mcpTools);
});

test('an explicit OUT2 LOW needs no earlier HIGH and a read alone never authorizes a later inferred target', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
  await $.prompt.submit({ text: 'Read digital OUT2 status.', wait: false, origin: { kind: 'composer' } });
  const ambiguous = await $.prompt.submit({ text: 'Turn it off', wait: false, origin: { kind: 'composer' } });
  expect(ambiguous.context?.join('\n')).toContain('No prior explicit digital-output control target is known');
  expect(ambiguous.context?.join('\n').includes('{"mask":2')).toBe(false);
  const low = await $.prompt.submit({ text: 'Turn off the LED connected to digital OUT2.', wait: false, origin: { kind: 'composer' } });
  expect(low.context?.join('\n')).toContain('{"mask":2,"values":0}');
  expectNoHookActuation(fetched, mcpTools);
});

test('Stop analysis stays on the camera workflow even after an OUT2 operator request', async ($, on) => {
  stub(on);
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  const plain = await $.prompt.submit({ text: 'Stop the analysis.', wait: false, origin: { kind: 'composer' } });
  expect((plain.context || []).join('\n').includes('{"mask":')).toBe(false);
  const result = await $.prompt.submit({ text: 'Stop the camera analysis.', wait: false, origin: { kind: 'composer' } });
  expect(result.text).toBe('Stop the camera analysis.');
  expect(result.context).toBeUndefined();
});

test('a later camera authoring turn makes bare Stop ambiguous rather than clearing an older output target', async ($, on) => {
  stub(on);
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  await $.prompt.submit({ text: 'Track the animal in the camera view.', wait: false, origin: { kind: 'composer' } });
  const result = await $.prompt.submit({ text: 'Stop', wait: false, origin: { kind: 'composer' } });
  expect(result.context?.join('\n')).toContain('No prior explicit digital-output control target is known');
  expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
});

test('clearing a DIO-only chat forgets its output target', async ($, on) => {
  const mcpTools: string[] = [];
  const fetched = stub(on, { mcpTools });
  on('session.end', ($, event) => ({ sessionId: event.sessionId }));
  await $.prompt.submit({ text: 'Turn on digital OUT2.', wait: false, origin: { kind: 'composer' } });
  await $.session.end({ reason: 'clear', sessionId: 'old-chat', resume: { id: 'old-chat' } });
  const result = await $.prompt.submit({ text: 'Turn it off', wait: false, origin: { kind: 'composer' } });
  expect((result.context || []).join('\n').includes('{"mask":')).toBe(false);
  expectNoHookActuation(fetched, mcpTools);
});

for (const text of [
  'Turn on camera-status RGB LED2.', 'Set GPIO20 HIGH.', 'Turn on LED2.',
  'Turn on OUT20.', 'Turn on digital OUT5.', 'Turn on OUT1-4.',
]) {
  test(`an ambiguous or unqualified hardware name does not become an OUT2 write: ${text}`, async ($, on) => {
    const mcpTools: string[] = [];
    const fetched = stub(on, { mcpTools });
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
    expect(result.context?.join('\n').includes('digital I/O on the selected')).toBe(false);
    expectNoHookActuation(fetched, mcpTools);
  });
}

for (const text of [
  'When a person enters the centre, turn digital OUT2 HIGH.',
  'Write a callback that sets digital OUT2 HIGH.',
  'Track people and turn digital OUT2 on.',
]) {
  test(`mixed or conditional output automation requires clarification: ${text}`, async ($, on) => {
    const mcpTools: string[] = [];
    const fetched = stub(on, { mcpTools });
    const result = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } });
    expect(result.text).toBe(text);
    expect(result.context?.join('\n')).toContain('Clarify the independent operator action first');
    expect(result.context?.join('\n')).toContain('Camera callbacks stay isolated');
    expect(result.context?.join('\n').includes('{"mask":')).toBe(false);
    expectNoHookActuation(fetched, mcpTools);
  });
}
