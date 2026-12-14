// FrameLab Setup webview API: review and approval of the retired Claude plugin migration, per-choice errors.
// Runs the real launcher against a staged offline bundle with a disposable profile (never the real home).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { pretty, readJson, rootBundle, sha256, temp, write } from '../../../packaging/reference-installer/test/helpers.mjs';
import { startSetup } from '../assets/launcher/framelab-setup.mjs';

const launcher = resolve(fileURLToPath(import.meta.url), '../../assets/launcher');
const id = 'framelab@thorvision-framelab-2646740e6c36';

const aliasText = '---\nname: framelab\ndisable-model-invocation: true\n---\nOpen the native sidebar.\n';

async function setup(t, { pluginEnabled = true, alias = false, chooseFolder } = {}) {
  const root = temp('framelab-launcher-test-');
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const bundle = rootBundle(join(root, 'package'), 'launcher').root;
  // The retired plugin saved an address among its options; setup reads past it and never shows or uses it.
  write(home, { '.claude/settings.json': pretty({ theme: 'dark', enabledPlugins: { [id]: pluginEnabled },
    pluginConfigs: { [id]: { options: { device_url: 'http://10.9.8.7:8000/framelab' } } } }) });
  // The old mod's user-scope /framelab alias with its ownership sidecar.
  if (alias) write(home, { '.claude/skills/framelab/SKILL.md': aliasText, '.claude/skills/framelab/.framelab-managed.json':
    pretty({ schema: 'thorvision.framelab-alias-skill/1', sha256: sha256(aliasText), workspaces: [join(root, 'old workspace')] }) });
  // PATH without a Claude CLI: the installer edits the settings JSON directly.
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), PATH: '' };
  const server = await startSetup({ installer: join(bundle, 'install-framelab.mjs'), page: join(launcher, 'framelab-setup.html'), env,
    chooseFolder: chooseFolder || (async () => project) });
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const [origin, secret] = server.url.split('/#');
  const api = async (route, body) => {
    const response = await fetch(origin + '/api/' + route, body === undefined ? { headers: { Authorization: 'Bearer ' + secret } }
      : { method: 'POST', headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const settle = async () => {
    for (;;) {
      const { body } = await api('state');
      if (body.phase !== 'installing') return body;
      await new Promise(done => setTimeout(done, 100));
    }
  };
  return { home, project, api, settle, settings: join(home, '.claude', 'settings.json') };
}

test('setup lists the old plugin, stops when declined, migrates on approval, and keeps errors with their own agent', async t => {
  const ctx = await setup(t);
  const original = readFileSync(ctx.settings, 'utf8');
  const claude = { agent: 'claude', scope: 'user' };
  let review = await ctx.api('review', claude);
  assert.equal(review.status, 200);
  assert.deepEqual(review.body.changes.map(change => change.label), ['Disable old FrameLab plugin (user scope)']);
  assert.ok(!JSON.stringify(review.body).includes('10.9.8.7'));

  // Declined: nothing is approved, the installer stops and nothing changes.
  assert.equal((await ctx.api('install', { ...claude, approve: [] })).status, 202);
  let state = await ctx.settle();
  assert.equal(state.phase, 'failed');
  assert.match(state.error, /Setup stopped without changes/);
  assert.ok(!state.error.includes('10.9.8.7'));
  assert.equal(readFileSync(ctx.settings, 'utf8'), original);

  // Switching to Codex retires the Claude failure, and Codex needs no Claude change.
  const codex = { agent: 'codex', scope: 'project', workspace: ctx.project };
  review = await ctx.api('review', codex);
  assert.deepEqual(review.body.changes, []);
  state = (await ctx.api('state')).body;
  assert.equal(state.phase, 'ready');
  assert.equal(state.error, '');

  // An approval that does not match the current review is refused without changes.
  await ctx.api('install', { ...claude, approve: ['stale|user|Disable old FrameLab plugin (user scope)'] });
  state = await ctx.settle();
  assert.match(state.error, /changed after you reviewed them/);
  assert.equal(readFileSync(ctx.settings, 'utf8'), original);

  review = await ctx.api('review', claude);
  await ctx.api('install', { ...claude, approve: review.body.changes.map(change => change.key) });
  state = await ctx.settle();
  assert.equal(state.phase, 'done', state.error);
  assert.equal(readJson(ctx.settings).enabledPlugins[id], false);
  assert.equal(readJson(ctx.settings).theme, 'dark');
  assert.ok(readJson(join(ctx.home, '.claude', '.claude.json')).mcpServers.framelab);
});

test('a Codex installation succeeds while the Claude plugin stays untouched', async t => {
  const ctx = await setup(t);
  const original = readFileSync(ctx.settings, 'utf8');
  for (const choice of [{ agent: 'codex', scope: 'user' }]) {
    assert.deepEqual((await ctx.api('review', choice)).body.changes, []);
    await ctx.api('install', { ...choice, approve: [] });
    const state = await ctx.settle();
    assert.equal(state.phase, 'done', state.error);
  }
  assert.equal(readFileSync(ctx.settings, 'utf8'), original);
});

test('the old /framelab command is its own approval item: kept when unticked, removed when approved', async t => {
  const user = { agent: 'claude', scope: 'user' };
  for (const approveCommand of [false, true]) {
    const ctx = await setup(t, { pluginEnabled: true, alias: true });
    const review = (await ctx.api('review', user)).body;
    assert.deepEqual(review.changes.map(change => change.label),
      ['Disable old FrameLab plugin (user scope)', 'Remove old /framelab command (user scope)']);
    assert.deepEqual(review.kept, []);
    const approve = review.changes.filter(change => change.kind === 'plugin' || approveCommand).map(change => change.key);
    await ctx.api('install', { ...user, approve });
    const state = await ctx.settle();
    assert.equal(state.phase, 'done', state.error);
    assert.equal(readJson(ctx.settings).enabledPlugins[id], false);
    assert.equal(existsSync(join(ctx.home, '.claude', 'skills', 'framelab', 'SKILL.md')), !approveCommand);
  }
});

// Returns the setup link the launcher printed (null if none) once the launcher process has exited,
// so its folder can be removed afterwards.
function launch(script, cwd) {
  const proc = spawn(process.execPath, [script, '--no-open'], { cwd, env: { ...process.env, FRAMELAB_SETUP_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', url = null;
  const timer = setTimeout(() => proc.kill(), 15000);
  for (const stream of [proc.stdout, proc.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    const match = /http:\/\/127\.0\.0\.1:\d+\/#\S+/.exec(output);
    if (match && !url) { url = match[0]; proc.kill(); }
  });
  return new Promise(done => proc.once('exit', code => { clearTimeout(timer); done({ url, output: output + `\n(exited ${code})` }); }));
}

test('the launcher starts when its folder is opened through a link', async t => {
  // macOS /tmp is a link to /private/tmp; Windows junctions behave the same way.
  const root = temp('framelab-launcher-link-');
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const real = join(root, 'extracted');
  mkdirSync(join(real, 'payload', 'FrameLab'), { recursive: true });
  for (const name of ['framelab-setup.mjs', 'framelab-setup.html']) copyFileSync(join(launcher, name), join(real, name));
  write(real, { 'payload/FrameLab/install-framelab.mjs': '// placeholder: the launcher only checks that it exists\n' });
  const linked = join(root, 'linked');
  symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir');
  for (const folder of [real, linked]) {
    const result = await launch(join(folder, 'framelab-setup.mjs'), root);
    assert.ok(result.url, `no setup link when opened from ${folder}:\n${result.output}`);
  }
});

test('an already disabled plugin with a leftover /framelab command offers only the command', async t => {
  const ctx = await setup(t, { pluginEnabled: false, alias: true });
  const review = (await ctx.api('review', { agent: 'claude', scope: 'user' })).body;
  assert.deepEqual(review.changes.map(change => change.label), ['Remove old /framelab command (user scope)']);
  await ctx.api('install', { agent: 'claude', scope: 'user', approve: review.changes.map(change => change.key) });
  const state = await ctx.settle();
  assert.equal(state.phase, 'done', state.error);
  assert.ok(!existsSync(join(ctx.home, '.claude', 'skills', 'framelab')));
});

test('a choice is reviewed while the folder chooser is open, but nothing installs until it closes', async t => {
  let opened, close;
  const chooserOpen = new Promise(done => { opened = done; });
  const ctx = await setup(t, { chooseFolder: () => new Promise(done => { close = done; opened(); }) });
  const browse = ctx.api('folder', {});
  await chooserOpen;
  // The page reviews as soon as the choice changes, for example to the user account while the chooser is open.
  const user = { agent: 'codex', scope: 'user' };
  const review = await ctx.api('review', user);
  assert.equal(review.status, 200, review.body.error);
  assert.deepEqual(review.body.changes, []);
  assert.equal((await ctx.api('install', { ...user, approve: [] })).status, 409);
  assert.equal((await ctx.api('close', {})).status, 409);
  close(ctx.project);
  assert.deepEqual((await browse).body, { workspace: ctx.project });
  assert.equal((await ctx.api('state')).body.phase, 'ready');
});

// Finds the dialog of a folder chooser that process `parent` started, waiting up to 30 seconds for it.
// Returns the chooser's process id, whether its dialog is topmost and the dialog's screen rectangle, or null.
function chooserDialog(parent) {
  const script = [
    '$ProgressPreference = "SilentlyContinue"',
    'Add-Type -TypeDefinition @\'',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public static class ChooserProbe {',
    '  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);',
    '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);',
    '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);',
    '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);',
    '  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);',
    '  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }',
    '  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);',
    '  // Topmost flag (1 or 0) and rectangle of the visible dialog window that process `target` owns.',
    '  public static int[] Find(uint target) {',
    '    int[] found = null;',
    '    EnumWindows(delegate (IntPtr hwnd, IntPtr unused) {',
    '      uint pid;',
    '      GetWindowThreadProcessId(hwnd, out pid);',
    '      var name = new StringBuilder(64);',
    '      GetClassName(hwnd, name, 64);',
    '      if (pid != target || name.ToString() != "#32770" || !IsWindowVisible(hwnd)) return true;',
    '      RECT rect;',
    '      GetWindowRect(hwnd, out rect);',
    '      bool topmost = (GetWindowLongPtr(hwnd, -20).ToInt64() & 0x8) != 0;',
    '      found = new int[] { topmost ? 1 : 0, rect.Left, rect.Top, rect.Right, rect.Bottom };',
    '      return false;',
    '    }, IntPtr.Zero);',
    '    return found;',
    '  }',
    '}',
    '\'@',
    '$deadline = (Get-Date).AddSeconds(30)',
    'while ((Get-Date) -lt $deadline) {',
    `  foreach ($chooser in Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent} AND Name='powershell.exe'") {`,
    '    if ($chooser.ProcessId -eq $PID) { continue }',
    '    $found = [ChooserProbe]::Find([uint32]$chooser.ProcessId)',
    '    if ($found) {',
    '      [Console]::Write((@{pid = $chooser.ProcessId; topmost = [bool]$found[0]; rect = @($found[1..4])} | ConvertTo-Json -Compress))',
    '      exit 0',
    '    }',
    '  }',
    '  Start-Sleep -Milliseconds 250',
    '}',
  ].join('\n');
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  proc.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  return new Promise((done, fail) => {
    proc.once('error', fail);
    proc.once('close', () => done(output.trim() ? JSON.parse(output) : null));
  });
}

// Opens the real folder chooser on this desktop, so it runs only when asked to.
test('the Windows folder chooser opens above the browser that asked for it', {
  skip: process.platform !== 'win32' || process.env.FRAMELAB_GUI_TESTS !== '1'
    ? 'opens a window on the desktop: run on Windows with FRAMELAB_GUI_TESTS=1' : false,
}, async t => {
  const root = temp('framelab-launcher-chooser-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, { 'install-framelab.mjs': '// placeholder: choosing a folder does not run the installer\n' });
  const server = await startSetup({ installer: join(root, 'install-framelab.mjs'), page: join(launcher, 'framelab-setup.html') });
  t.after(() => server.close());
  const [origin, secret] = server.url.split('/#');
  const browse = fetch(origin + '/api/folder', { method: 'POST', body: '{}',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' } });
  const dialog = await chooserDialog(process.pid);
  try {
    assert.ok(dialog, 'the folder chooser showed no dialog');
    t.diagnostic(`dialog at ${dialog.rect.join(',')}`);
    // Windows keeps a window that a background process opens behind the active browser; only a topmost
    // dialog stays where the user can see it.
    assert.equal(dialog.topmost, true, 'the folder chooser dialog is not topmost, so it can open behind the browser');
  } finally {
    if (dialog) process.kill(dialog.pid);
    await browse;
  }
});
