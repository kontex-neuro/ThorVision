import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, accessSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const assetRoot = dirname(fileURLToPath(import.meta.url));
const hosts = [{id: 'codex', name: 'Codex'}, {id: 'claude', name: 'Claude Code'}];
const outputLimit = 12000;

function hostAvailable(id) {
  const windows = process.platform === 'win32';
  const folders = [...(process.env.PATH || '').split(delimiter), join(homedir(), '.local', 'bin')];
  const names = windows ? ['.exe', '.cmd', '.bat'].map(ext => id + ext) : [id];
  return folders.filter(Boolean).some(folder => names.some(name => {
    const bin = join(folder.replace(/^"|"$/g, ''), name);
    try {
      accessSync(bin, windows ? constants.F_OK : constants.X_OK);
      return statSync(bin).isFile();
    } catch { return false; }
  }));
}

function selectFolder() {
  // The chooser runs only after Browse is clicked. Pass fixed source and no shell input.
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'darwin') {
    throw new Error('Enter the full path to your project folder.');
  }
  // Windows does not let this background process bring its dialog to the front, so the dialog would open behind
  // the browser, with no taskbar button to find it by. A topmost owner keeps the dialog above the browser.
  const ps = [
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form -Property @{TopMost = $true}',
    '$folder = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$folder.Description = "Choose your FrameLab project folder"',
    'if ($folder.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($folder.SelectedPath) }',
    '$folder.Dispose()',
    '$owner.Dispose()',
  ].join('\n');
  const command = windows ? 'powershell.exe' : '/usr/bin/osascript';
  const args = windows ? ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')]
    : ['-e', 'try', '-e', 'return POSIX path of (choose folder with prompt "Choose your FrameLab project folder")',
      '-e', 'on error number -128', '-e', 'return ""', '-e', 'end try'];
  return new Promise((done, fail) => {
    const proc = spawn(command, args, {windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']});
    let result = '';
    proc.stdout.setEncoding('utf8').on('data', chunk => { result = (result + chunk).slice(-outputLimit); });
    proc.once('error', fail);
    proc.once('close', code => code === 0 ? done(result.replace(/[\r\n]+$/, ''))
      : fail(new Error('The folder chooser could not open. Enter the full path instead.')));
  });
}

function launchBrowser(url) {
  const [command, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['/usr/bin/open', [url]] : ['xdg-open', [url]];
  const proc = spawn(command, args, {stdio: 'ignore', detached: true, windowsHide: true});
  proc.on('error', () => console.error('Open the setup link printed above in a browser.'));
  proc.unref();
}

// Installer messages can mention device configuration; never show an address in the setup window.
const cleanError = text => text.replace(/\x1b\[[0-9;]*m/g, '')
  .replace(/https?:\/\/[^\s)]+/gi, '[address]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address]')
  .trim().split(/\r?\n/).slice(-12).join('\n');

function runInstaller(installer, choice, env, extra, keepOutput) {
  const args = [installer, '--agent', choice.agent, '--scope', choice.scope];
  if (choice.scope === 'project') args.push('--workspace', choice.workspace);
  const proc = spawn(process.execPath, [...args, ...extra], {
    cwd: dirname(installer), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  if (keepOutput) proc.stdout.setEncoding('utf8').on('data', chunk => { stdout = (stdout + chunk).slice(-64000); });
  else proc.stdout.resume(); // Routine installer output can contain device configuration.
  proc.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-outputLimit); });
  return new Promise(done => {
    proc.once('error', err => done({error: err.message}));
    proc.once('close', (code, signal) => done(code === 0 ? {stdout}
      : {error: cleanError(stderr) || 'Installer stopped (' + (signal || code) + '). Try again.'}));
  });
}

// Changes the installer needs approved before it edits agent settings, such as disabling the retired Claude plugin.
// The preflight output lists plugin identities and scopes only, never device addresses.
async function review(installer, choice, env) {
  const result = await runInstaller(installer, choice, env, ['--preflight'], true);
  if (result.error) throw new Error(result.error);
  let plan;
  try { plan = JSON.parse(result.stdout); } catch { throw new Error('Setup could not review this installation.'); }
  const changes = [
    ...(plan.legacyPlugins || []).map(item => ({kind: 'plugin', key: 'plugin|' + item.id + '|' + item.scope + '|' + item.label, label: item.label})),
    ...(plan.legacySkills || []).map(item => ({kind: 'skill', id: item.id, key: 'skill|' + item.id + '|' + item.label, label: item.label})),
  ];
  // Copies setup leaves in place (edited, or still used by the old plugin elsewhere) are reported, not offered.
  return {changes, kept: (plan.keptSkills || []).map(item => item.label)};
}

async function install(installer, choice, env, approve, done) {
  const extra = [];
  try {
    const {changes} = await review(installer, choice, env);
    const current = new Set(changes.map(change => change.key));
    if (approve.some(key => !current.has(key)))
      return done('Claude settings changed after you reviewed them. Review the listed changes again, then retry.');
    // The old plugin must be off everywhere this installation applies, so its items are approved together.
    const plugins = changes.filter(change => change.kind === 'plugin');
    if (plugins.length && plugins.every(change => approve.includes(change.key))) extra.push('--disable-legacy-plugins');
    const skills = changes.filter(change => change.kind === 'skill' && approve.includes(change.key)).map(change => change.id);
    if (skills.length) extra.push('--remove-legacy-skills', skills.join(','));
  } catch (error) { return done(error.message); }
  // Without approval the installer stops before it changes anything and explains why.
  const result = await runInstaller(installer, choice, env, extra, false);
  done(result.error || '');
}

function parseApproval(body) {
  const approve = body?.approve ?? [];
  if (!Array.isArray(approve) || approve.length > 32 || approve.some(key => typeof key !== 'string' || key.length > 2000))
    throw new Error('Invalid approval.');
  return approve;
}

function parseSelection(body) {
  if (!hosts.some(host => host.id === body?.agent)) throw new Error('Choose an agent.');
  if (!['project', 'user'].includes(body.scope)) throw new Error('Choose an installation scope.');
  if (body.scope === 'user') return {agent: body.agent, scope: 'user'};
  if (typeof body.workspace !== 'string' || !isAbsolute(body.workspace)
    || /[\x00-\x1f]/.test(body.workspace)) throw new Error('Enter the full path to your project folder.');
  return {agent: body.agent, scope: 'project', workspace: resolve(body.workspace)};
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected a JSON request.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 16000) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new Error('Invalid request.'); }
}

export async function startSetup({
  installer = join(assetRoot, 'payload', 'FrameLab', 'install-framelab.mjs'),
  page = join(assetRoot, 'framelab-setup.html'), env = process.env, chooseFolder = selectFolder,
} = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Install Node.js 22 or newer with npm, then reopen FrameLab Setup.');
  if (!statSync(installer, {throwIfNoEntry: false})?.isFile()) {
    throw new Error('Extract the entire FrameLab ZIP, then open FrameLab Setup from the extracted folder.');
  }
  const secret = randomBytes(32).toString('base64url');
  const nonce = randomBytes(18).toString('base64');
  const html = (await readFile(page, 'utf8')).replaceAll('SETUP_SCRIPT_NONCE', nonce);
  const installed = hosts.map(host => ({...host, detected: hostAvailable(host.id)}));
  let state = {phase: 'ready', selection: null, error: ''};
  let origin, idleTimer, browsing = false;
  const refreshTimer = () => {
    clearTimeout(idleTimer);
    if (state.phase === 'installing' || browsing) return;
    idleTimer = setTimeout(() => { server.close(); }, 15 * 60 * 1000);
    idleTimer.unref();
  };
  const server = createServer(async (req, res) => {
    const reply = (status, obj) => {
      res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
      res.end(JSON.stringify(obj));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'");
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
      return reply(403, {error: 'Open the link from FrameLab Setup.'});
    }
    if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      return res.end(html);
    }
    if (req.headers.authorization !== 'Bearer ' + secret) return reply(403, {error: 'Reopen the link from FrameLab Setup.'});
    refreshTimer();
    if (req.url === '/api/state' && req.method === 'GET') return reply(200, {...state, hosts: installed, platform: process.platform});
    if (req.method !== 'POST') return reply(404, {error: 'Unknown setup action.'});
    try {
      const body = await readBody(req);
      if (req.url === '/api/close' && state.phase !== 'installing' && !browsing) {
        reply(200, {closed: true});
        server.close();
        return;
      }
      // A review only reads agent settings, so it may run while the folder chooser is open: the page reviews as
      // soon as the choice changes, for example to the user account.
      if (state.phase === 'installing' || state.phase === 'done' || (browsing && req.url !== '/api/review')) {
        return reply(409, {error: 'Another setup action has already started.'});
      }
      if (req.url === '/api/folder') {
        browsing = true;
        refreshTimer();
        try { return reply(200, {workspace: await chooseFolder()}); }
        finally { browsing = false; refreshTimer(); }
      }
      if (req.url === '/api/review') {
        const selection = parseSelection(body);
        // Reviewing another choice retires the earlier failure so it cannot reappear for this one.
        if (state.phase === 'failed' && JSON.stringify(state.selection) !== JSON.stringify(selection)) state = {phase: 'ready', selection: null, error: ''};
        try { return reply(200, {selection, ...await review(installer, selection, env)}); }
        catch (error) { return reply(200, {selection, changes: [], kept: [], error: error.message}); }
      }
      if (req.url === '/api/install') {
        const selection = parseSelection(body);
        const approve = parseApproval(body);
        state = {phase: 'installing', selection, error: ''};
        refreshTimer();
        install(installer, selection, env, approve, error => {
          if (state.phase !== 'installing') return;
          state = {phase: error ? 'failed' : 'done', selection, error};
          refreshTimer();
        });
        return reply(202, state);
      }
      reply(404, {error: 'Unknown setup action.'});
    } catch (error) { reply(400, {error: error.message}); }
  });
  server.once('close', () => clearTimeout(idleTimer));
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  origin = 'http://127.0.0.1:' + server.address().port;
  refreshTimer();
  return {url: origin + '/#' + secret, close: () => server.close()};
}

// Compare real paths: opened through a linked folder (macOS /tmp, a Windows junction), argv[1] keeps the link
// while Node resolves the module URL, and a plain comparison would exit without starting or printing anything.
const realPath = path => { try { return realpathSync(path); } catch { return resolve(path); } };
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) {
  try {
    const {url} = await startSetup();
    console.log('FrameLab Setup\nKeep this window open during setup.\n\n' + url + '\n');
    if (!process.argv.includes('--no-open') && process.env.FRAMELAB_SETUP_NO_OPEN !== '1') launchBrowser(url);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
