#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installStartupSkill, planStartupSkill } from './startup-skill.mjs';

const addon = dirname(fileURLToPath(import.meta.url));
const pretty = value => JSON.stringify(value, null, 2) + '\n';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

function files(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error(`Unexpected link in Claude mod: ${entry.name}`);
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(root, name) : [name];
  });
}

function tree(root) {
  return Object.fromEntries(files(root).map(name => [name, hash(readFileSync(join(root, name)))]));
}

function options(args) {
  const result = {};
  const allowed = new Set(['runtime', 'workspace', 'device-url', 'config-dir', 'claude', 'scope']);
  for (let n = 0; n < args.length; n += 2) {
    const flag = args[n];
    if (!flag.startsWith('--') || !allowed.has(flag.slice(2)) || !args[n + 1] || args[n + 1].startsWith('--'))
      throw new Error('Use --runtime PACKAGE_ROOT --workspace ABSOLUTE_PATH --device-url URL [--config-dir DIR] [--claude EXECUTABLE] [--scope local|project|user].');
    result[flag.slice(2)] = args[n + 1];
  }
  for (const key of ['runtime', 'workspace']) if (!isAbsolute(result[key] || '')) throw new Error(`--${key} must be an absolute path.`);
  if (!result['device-url']) throw new Error('Provide the current --device-url.');
  if (result['config-dir'] && !isAbsolute(result['config-dir'])) throw new Error('--config-dir must be an absolute path.');
  if (result.scope && !['local', 'project', 'user'].includes(result.scope)) throw new Error('--scope must be local, project, or user.');
  return result;
}

function saved(path, text) {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) cpSync(path, `${path}.before-framelab-${Date.now()}-${process.hrtime.bigint()}.bak`);
  writeFileSync(path, text, 'utf8');
}

try {
  const flags = options(process.argv.slice(2));
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or newer is required.');
  const runtime = resolve(flags.runtime), workspace = resolve(flags.workspace);
  const cli = join(runtime, 'bin/thorvision-framelab.mjs');
  if (!existsSync(cli) || !existsSync(join(runtime, 'dist/tools/server.js'))) throw new Error('The installed standalone FrameLab runtime is missing. Install the runtime first.');
  const verify = spawnSync(process.execPath, [cli, 'verify'], { encoding: 'utf8', windowsHide: true });
  if (verify.status !== 0) throw new Error(`Runtime verification failed: ${verify.stderr || verify.stdout}`);
  const { validateDeviceUrl } = await import(pathToFileURL(join(runtime, 'dist/device-url.js')).href);
  const deviceUrl = validateDeviceUrl(flags['device-url']).href.replace(/\/$/, '');
  const environment = { ...process.env, ...(flags['config-dir'] ? { CLAUDE_CONFIG_DIR: resolve(flags['config-dir']) } : {}) };
  const claude = flags.claude || 'claude';
  function run(args, cwd = workspace) {
    const result = spawnSync(claude, args, { cwd, env: environment, encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(`Claude Code command failed (${args.slice(0, 3).join(' ')}): ${result.error?.message || result.stderr.trim() || result.stdout.trim()}`);
    return result.stdout.trim();
  }
  // A version check does not load the model, sign in, or contact the camera.
  const versionOutput = run(['--version'], addon);
  const version = versionOutput.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  if (!version) throw new Error(`Cannot read Claude Code version: ${versionOutput}`);
  const actual = version.slice(1).map(Number), minimum = [2, 1, 312];
  let acceptable = true;
  for (let n = 0; n < 3; n++) { if (actual[n] !== minimum[n]) { acceptable = actual[n] > minimum[n]; break; } }
  if (!acceptable) throw new Error('The FrameLab mod requires Claude Code 2.1.312 or newer.');
  const existingMcp = join(workspace, '.mcp.json');
  if (existsSync(existingMcp)) {
    const servers = readJson(existingMcp).mcpServers;
    if (servers?.framelab || servers?.thorvision) throw new Error('A standalone FrameLab MCP entry already exists in this workspace. Review and remove that duplicate entry before installing the mod. Keep unrelated MCP entries.');
  }
  const source = join(addon, 'marketplace');
  const priorReceiptPath = join(workspace, '.thorvision/claude-mod-install.json');
  const priorReceipt = existsSync(priorReceiptPath) ? readJson(priorReceiptPath) : {};
  const startup = planStartupSkill(workspace, join(source, 'thorvision-framelab/skills/start/SKILL.md'), priorReceipt.startupSkill);
  const sourceTree = tree(source), digest = hash(pretty(sourceTree));
  const workspaceId = hash(process.platform === 'win32' ? workspace.toLowerCase() : workspace).slice(0, 12);
  const marketplaceName = `thorvision-framelab-${workspaceId}`;
  const marketplace = join(workspace, '.thorvision/claude-mod', digest.slice(0, 16), 'marketplace');
  const manifest = readJson(join(source, '.claude-plugin/marketplace.json'));
  manifest.name = marketplaceName;
  // Keep a permanent source for Claude's marketplace cache after the ZIP is removed.
  if (!existsSync(marketplace)) {
    mkdirSync(dirname(marketplace), { recursive: true });
    cpSync(source, marketplace, { recursive: true, errorOnExist: true, force: false });
    writeFileSync(join(marketplace, '.claude-plugin/marketplace.json'), pretty(manifest));
  } else {
    const expected = { ...sourceTree, '.claude-plugin/marketplace.json': hash(pretty(manifest)) };
    if (JSON.stringify(tree(marketplace)) !== JSON.stringify(expected)) throw new Error('The managed Claude marketplace changed locally. Review it before reinstalling.');
  }
  const pluginId = `framelab@${marketplaceName}`;
  const configured = JSON.parse(run(['plugin', 'marketplace', 'list', '--json']));
  const previous = configured.find(item => item.name === marketplaceName);
  if (previous) {
    const priorSource = previous.path || previous.source?.path || previous.source?.url || previous.source;
    if (typeof priorSource !== 'string' || resolve(priorSource) !== resolve(marketplace)) throw new Error('A different source uses this FrameLab marketplace name. Review it before reinstalling.');
  }
  const installed = JSON.parse(run(['plugin', 'list', '--json']));
  const conflicting = installed.find(item => /^(?:thorvision-framelab|framelab)@/.test(item.id || item.name || '') && (item.id || item.name) !== pluginId);
  if (conflicting) throw new Error('Another FrameLab mod is already installed. Review that installation before adding a second mod.');
  const scope = flags.scope || 'local';
  if (!previous) run(['plugin', 'marketplace', 'add', marketplace, '--scope', scope, '--json']);
  run(['plugin', 'install', pluginId, '--scope', scope,
    '--config', `bridge_dir=${runtime}`, '--config', `device_url=${deviceUrl}`, '--config', `workspace=${workspace}`, '--json']);
  const configuredResult = JSON.parse(run(['plugin', 'configure', pluginId, '--json']));
  const receipt = { schema: 'thorvision.claude-mod-install/1', installed: true, pluginId, marketplace, sourceSha256: digest,
    runtime, workspace, deviceUrl, scope, claudeVersion: actual.join('.'), configurationChecked: true,
    next: 'Restart Claude Code in this workspace. Use /start-framelab to begin, /framelab to reopen the pane, and /close-framelab to leave authoring mode. Direct I/O uses /framelab:digital-io.' };
  // The CLI's configuration inspection succeeds only after it can resolve the plugin.
  if (configuredResult?.pluginId !== pluginId || configuredResult.inputs?.bridge_dir !== runtime
      || configuredResult.inputs?.workspace !== workspace || configuredResult.inputs?.device_url !== deviceUrl
      || configuredResult.unconfigured?.length)
    throw new Error('Claude Code did not save the expected runtime, workspace, and device URL. Review the mod configuration.');
  const finalPlugins = JSON.parse(run(['plugin', 'list', '--json']));
  const finalPlugin = finalPlugins.find(item => item.id === pluginId);
  if (!finalPlugin?.enabled || finalPlugin.errors?.length || !finalPlugin.mcpServers?.framelab)
    throw new Error('Claude Code did not load and enable the FrameLab mod with its MCP server. Review `claude plugin list --json` in this project.');
  receipt.startupSkill = installStartupSkill(startup);
  saved(priorReceiptPath, pretty(receipt));
  console.log(pretty(receipt));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
