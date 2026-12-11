#!/usr/bin/env node
// Checks an installed FrameLab setup the way a new user runs it. Run this script with the Node.js
// runtime that the installer installed:
//
//   <install folder>/node/node smoke-test.mjs --setup <install folder>/setup [--keep]
//
// It opens FrameLab Setup without a browser, installs FrameLab for Codex and for Claude Code into a
// temporary project, and starts the registered MCP server. The child processes get a temporary home
// folder and a system-only PATH, so nothing depends on, or changes, a Node.js or agent setup on this
// computer.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const option = name => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
if (!option('--setup')) {
  console.error('Usage: node smoke-test.mjs --setup <folder containing framelab-setup.mjs> [--keep]');
  process.exit(2);
}
const setup = resolve(option('--setup'));
const windows = process.platform === 'win32';
const root = mkdtempSync(join(tmpdir(), 'flsmoke-'));
const home = join(root, 'home');
const workspace = join(root, 'project');
for (const folder of [workspace, join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')]) mkdirSync(folder, {recursive: true});

const systemPath = windows
  ? [join(process.env.SystemRoot, 'System32'), process.env.SystemRoot, join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0')]
  : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:path|home|userprofile|appdata|localappdata|codex_home|claude_config_dir|thorvision_.*|npm_.*|node_.*)$/i.test(name)));
Object.assign(env, {PATH: systemPath.join(delimiter), HOME: home, USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'), FRAMELAB_SETUP_NO_OPEN: '1'});

const children = new Set();
function start(args) {
  const child = spawn(process.execPath, args, {env, cwd: workspace, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
  children.add(child);
  child.output = '';
  child.errors = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { child.output += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { child.errors = (child.errors + chunk).slice(-4000); });
  child.exited = new Promise(done => child.once('close', (code, signal) => { children.delete(child); done(signal || code); }));
  return child;
}

let over = false;  // The check has ended: waits that lost a race stop instead of keeping the process alive.
async function until(check, seconds, what) {
  for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline && !over;) {
    const value = await check();
    if (value) return value;
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error('Timed out waiting for ' + (typeof what === 'function' ? what() : what) + '.');
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function setupThroughTheWindow() {
  const launcher = start([join(setup, 'framelab-setup.mjs'), '--no-open']);
  let closing = false;
  const stopped = launcher.exited.then(code => {
    if (!closing) throw new Error('FrameLab Setup stopped (' + code + '): ' + launcher.errors);
  });
  const link = await Promise.race([stopped, until(() => launcher.output.match(/http:\/\/127\.0\.0\.1:\d+\/#[\w-]+/)?.[0], 30, 'the setup link')]);
  const [origin, secret] = link.split('/#');
  const call = async (path, body) => {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {Authorization: 'Bearer ' + secret, ...(body ? {'Content-Type': 'application/json'} : {})},
      body: body && JSON.stringify(body),
    });
    return {status: response.status, body: await response.json()};
  };
  const page = await fetch(origin + '/');
  expect(page.status === 200 && (await page.text()).includes('FrameLab'), 'The setup page did not load.');
  const ready = await call('/api/state');
  expect(ready.body.phase === 'ready' && ready.body.platform === process.platform, 'Setup is not ready: ' + JSON.stringify(ready.body));
  const choice = {agent: 'codex', scope: 'project', workspace};
  const review = await call('/api/review', choice);
  expect(review.status === 200 && !review.body.error, 'Setup review failed: ' + JSON.stringify(review.body));
  const begun = await call('/api/install', {...choice, approve: []});
  expect(begun.status === 202, 'Setup did not start: ' + JSON.stringify(begun.body));
  const finished = await Promise.race([stopped, until(async () => {
    const state = (await call('/api/state')).body;
    return state.phase === 'installing' ? null : state;
  }, 600, 'the installation')]);
  expect(finished.phase === 'done', 'Setup failed: ' + finished.error);
  closing = true;
  const closed = await call('/api/close', {});
  expect(closed.body.closed === true, 'Setup did not close: ' + JSON.stringify(closed.body));
  expect(await launcher.exited === 0, 'FrameLab Setup ended with an error: ' + launcher.errors);
}

async function setupFromTheCommandLine() {
  const installer = start([join(setup, 'payload', 'FrameLab', 'install-framelab.mjs'),
    '--agent', 'claude', '--scope', 'project', '--workspace', workspace, '--quiet']);
  expect(await installer.exited === 0, 'The Claude Code installation failed: ' + installer.errors);
}

function receipt(agent) {
  const record = JSON.parse(readFileSync(join(workspace, '.thorvision', 'installations', agent + '.json'), 'utf8'));
  expect(record.checks?.local === 'passed', 'The ' + agent + ' installation did not record a passed local check.');
  expect(resolve(record.runtime).startsWith(home), 'The runtime was installed outside the temporary home: ' + record.runtime);
  expect(existsSync(join(record.runtime, 'bin', 'thorvision-framelab.mjs')), 'The installed runtime is incomplete: ' + record.runtime);
  return record;
}

// Start the MCP server exactly as it was registered and ask it for its tools.
async function registeredServerAnswers() {
  const entry = JSON.parse(readFileSync(join(workspace, '.mcp.json'), 'utf8')).mcpServers.framelab;
  expect(resolve(entry.command) === resolve(process.execPath),
    'Claude Code would start ' + entry.command + ' instead of the installed Node.js runtime ' + process.execPath);
  const server = start(entry.args);
  let finished = false;
  const stopped = server.exited.then(code => {
    if (!finished) throw new Error('The registered MCP server stopped (' + code + ') before it answered: ' + server.errors);
  });
  stopped.catch(() => {});
  const send = message => server.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
  const reply = id => Promise.race([stopped, until(() => server.output.split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return {}; }
  }).find(message => message.id === id), 60, () => 'the MCP server (' + server.errors + ')')]);
  send({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: {name: 'framelab-installer-smoke-test', version: '1'}}});
  const hello = await reply(1);
  expect(hello.result?.serverInfo, 'The MCP server refused to start a session: ' + JSON.stringify(hello));
  send({method: 'notifications/initialized'});
  send({id: 2, method: 'tools/list'});
  const tools = (await reply(2)).result?.tools || [];
  expect(tools.length > 0, 'The MCP server listed no tools.');
  finished = true;
  server.kill();
  await server.exited;
  return {server: hello.result.serverInfo, tools: tools.length};
}

try {
  await setupThroughTheWindow();
  const codex = receipt('codex');
  const registration = readFileSync(join(workspace, '.codex', 'config.toml'), 'utf8');
  expect([process.execPath, JSON.stringify(process.execPath).slice(1, -1)].some(path => registration.includes(path)),
    'The Codex registration does not start the installed Node.js runtime ' + process.execPath);
  await setupFromTheCommandLine();
  receipt('claude');
  const mcp = await registeredServerAnswers();
  console.log(JSON.stringify({ok: true, node: process.execPath, nodeVersion: process.version, platform: process.platform,
    version: codex.distributionVersion, runtimeArtifactSha256: codex.runtimeArtifactSha256, mcpServer: mcp.server, tools: mcp.tools}, null, 2));
} catch (error) {
  console.error('Installer smoke test failed: ' + error.message);
  process.exitCode = 1;
} finally {
  over = true;
  for (const child of children) child.kill();
  if (argv.includes('--keep')) console.error('Kept ' + root);
  else rmSync(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 300});
}
