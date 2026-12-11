#!/usr/bin/env node
// Offline stand-in for the Claude Code plugin CLI used by installer tests.
// Behaviors mirror Claude Code 2.1.332 as observed with an isolated CLAUDE_CONFIG_DIR:
// - `plugin marketplace add` with an existing name re-points the source and keeps plugins;
// - `plugin marketplace remove` also uninstalls its plugins and deletes their options;
// - `plugin update` and `plugin install` of an installed same-version plugin keep the
//   cached bytes; only uninstall + install refreshes installPath;
// - `plugin uninstall` deletes saved options; `directory` options are saved with forward
//   slashes (FAKE_CLAUDE_NORMALIZE=0 disables this, like 2.1.312).
// Fault injection: FAKE_CLAUDE_FAIL="plugin install" fails the first matching command.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const config = process.env.CLAUDE_CONFIG_DIR;
if (!config) { console.error('fake claude requires CLAUDE_CONFIG_DIR'); process.exit(2); }
const statePath = join(config, 'fake-state.json');
const load = () => existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { marketplaces: {}, plugins: {}, configs: {}, unrelated: {} };
const state = load();
const save = () => { mkdirSync(config, { recursive: true }); writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n'); };
const args = process.argv.slice(2);
const cwd = resolve(process.cwd());
mkdirSync(config, { recursive: true });
appendFileSync(join(config, 'fake-calls.log'), JSON.stringify(args) + '\n');
const out = value => { console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2)); process.exit(0); };
const fail = (message, code = 1) => { console.error(message); process.exit(code); };
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const options = name => args.flatMap((value, i) => value === name ? [args[i + 1]] : []);
const visible = record => record.scope === 'user' || record.project === cwd;
const key = (id, scope) => `${id}|${scope}|${scope === 'user' ? '' : cwd}`;

const failure = process.env.FAKE_CLAUDE_FAIL;
if (failure && args.join(' ').startsWith(failure)) {
  const marker = join(config, 'fake-failed-once');
  if (!existsSync(marker)) { writeFileSync(marker, failure); fail(`Injected failure: ${failure}`); }
}

if (args[0] === '--version') out(`${process.env.FAKE_CLAUDE_VERSION || '2.1.332'} (Claude Code)`);
if (args[0] !== 'plugin') fail('unsupported');
const [, group, action] = args;

function marketplace(name) {
  const record = Object.values(state.marketplaces).find(item => item.name === name && visible(item));
  if (!record) return null;
  const manifest = JSON.parse(readFileSync(join(record.path, '.claude-plugin/marketplace.json'), 'utf8'));
  return { record, manifest };
}

function pluginDir(id) {
  const [name, market] = id.split('@');
  const found = marketplace(market);
  const entry = found?.manifest.plugins.find(item => item.name === name);
  if (!entry) return null;
  return { dir: join(found.record.path, entry.source), entry, market };
}

if (group === 'marketplace') {
  if (action === 'list') out(Object.values(state.marketplaces).filter(visible).map(item => ({ name: item.name, source: 'directory', path: item.path, installLocation: item.path })));
  if (action === 'add') {
    const path = resolve(args[3]);
    const scope = option('--scope') || 'user';
    const manifest = JSON.parse(readFileSync(join(path, '.claude-plugin/marketplace.json'), 'utf8'));
    const existing = Object.entries(state.marketplaces).find(([, item]) => item.name === manifest.name && visible(item));
    if (existing && process.env.FAKE_CLAUDE_NO_REPOINT === '1') fail(`Marketplace '${manifest.name}' already exists`);
    if (existing) delete state.marketplaces[existing[0]];
    state.marketplaces[`${manifest.name}|${scope}|${scope === 'user' ? '' : cwd}`] = { name: manifest.name, path, scope, project: scope === 'user' ? undefined : cwd };
    save();
    out({ command: 'marketplace-add', outcome: 'ok', marketplace: manifest.name });
  }
  if (action === 'remove') {
    const name = args[3];
    for (const [k, item] of Object.entries(state.marketplaces)) if (item.name === name && visible(item)) delete state.marketplaces[k];
    for (const [k, item] of Object.entries(state.plugins)) if (item.id.endsWith(`@${name}`) && visible(item)) { delete state.plugins[k]; delete state.configs[item.id]; }
    save();
    out({ command: 'marketplace-remove', outcome: 'ok', marketplace: name });
  }
}

const installed = () => Object.values(state.plugins).filter(visible);
if (group === 'list') {
  // `plugin list --json`
  out(installed().map(item => {
    const source = pluginDir(item.id);
    let mcpServers;
    try { mcpServers = JSON.parse(readFileSync(join(item.installPath, '.mcp.json'), 'utf8')).mcpServers; } catch { /* none */ }
    return { id: item.id, version: item.version, scope: item.scope, enabled: item.enabled, installPath: item.installPath,
      ...(source ? { readFromFolder: source.dir } : {}), ...(item.project ? { projectPath: item.project } : {}), ...(mcpServers ? { mcpServers } : {}) };
  }));
}

const pluginId = action;
const scope = option('--scope') || option('-s') || 'user';
const normalize = process.env.FAKE_CLAUDE_NORMALIZE !== '0';
function applyConfig(target, schema) {
  const values = { ...(state.configs[target] || {}) };
  for (const pair of options('--config')) {
    const at = pair.indexOf('=');
    const name = pair.slice(0, at);
    let value = pair.slice(at + 1);
    if (!schema[name]) fail(`Unknown option ${name}`);
    if (schema[name].type === 'directory' && normalize) value = value.replace(/\\/g, '/');
    values[name] = value;
  }
  state.configs[target] = values;
}
const schemaOf = dir => JSON.parse(readFileSync(join(dir, '.claude-plugin/plugin.json'), 'utf8')).userConfig || {};

if (group === 'install') {
  const source = pluginDir(pluginId);
  if (!source) { console.log(JSON.stringify({ command: 'install', outcome: 'failed', failureCode: 'not_found' })); process.exit(1); }
  const k = key(pluginId, scope);
  const manifest = JSON.parse(readFileSync(join(source.dir, '.claude-plugin/plugin.json'), 'utf8'));
  if (!state.plugins[k]) {
    const cache = join(config, 'plugins', 'cache', source.market, pluginId.split('@')[0], manifest.version);
    rmSync(cache, { recursive: true, force: true });
    cpSync(source.dir, cache, { recursive: true });
    state.plugins[k] = { id: pluginId, version: manifest.version, scope, enabled: true, installPath: cache, project: scope === 'user' ? undefined : cwd };
  }
  applyConfig(pluginId, schemaOf(source.dir));
  save();
  out({ command: 'install', outcome: 'ok', pluginId, scope, configApplied: true });
}
if (group === 'uninstall') {
  const k = key(pluginId, scope);
  if (!state.plugins[k]) { console.log(JSON.stringify({ command: 'uninstall', outcome: 'failed', failureCode: 'not_installed' })); process.exit(1); }
  rmSync(state.plugins[k].installPath, { recursive: true, force: true });
  mkdirSync(state.plugins[k].installPath, { recursive: true });
  delete state.plugins[k];
  delete state.configs[pluginId];
  save();
  out({ command: 'uninstall', outcome: 'ok', pluginId, scope, keptData: args.includes('--keep-data') });
}
if (group === 'update') out({ command: 'update', outcome: 'ok', pluginId, updateOutcome: 'up_to_date' });
if (group === 'enable') {
  const record = installed().find(item => item.id === pluginId);
  if (!record) fail('not installed');
  record.enabled = true;
  save();
  out({ command: 'enable', outcome: 'ok' });
}
if (group === 'disable') {
  // Claude Code 2.1.337 `plugin disable ID --scope S` writes false into that scope's settings file
  // (user: CLAUDE_CONFIG_DIR, project/local: the working folder) and rewrites it with sorted keys.
  // FAKE_CLAUDE_DISABLE=extra also changes an unrelated setting, to exercise the installer's verification.
  const file = scope === 'user' ? join(config, 'settings.json') : join(cwd, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  settings.enabledPlugins = { ...settings.enabledPlugins, [pluginId]: false };
  if (process.env.FAKE_CLAUDE_DISABLE === 'extra') settings.unexpected = true;
  // Like the real CLI, also update Claude's global configuration (FAKE_CLAUDE_GLOBAL names that file).
  const global = process.env.FAKE_CLAUDE_GLOBAL;
  if (global) {
    const document = existsSync(global) ? JSON.parse(readFileSync(global, 'utf8')) : {};
    writeFileSync(global, JSON.stringify({ ...document, numStartups: (document.numStartups || 0) + 1 }, null, 2) + '\n');
  }
  const sorted = value => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(sorted(settings), null, 2) + '\n');
  out({ command: 'disable', outcome: 'ok', pluginId, scope });
}
if (group === 'configure') {
  const record = installed().find(item => item.id === pluginId);
  if (!record) fail(`No installed plugin has the id "${pluginId}".`);
  const schema = schemaOf(record.installPath);
  const inputs = state.configs[pluginId] || {};
  out({ pluginId, schema, inputs, configured: Object.keys(inputs), unconfigured: Object.keys(schema).filter(name => !(name in inputs)) });
}
fail(`unsupported: ${args.join(' ')}`);
