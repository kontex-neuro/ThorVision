// Migration from the retired native Claude FrameLab plugin to standalone MCP and portable skills.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { projectEntry } from '../codex/codex-config.mjs';
import { calls, fakeClaude, node, pretty, readJson, rootBundle, temp, write } from './helpers.mjs';

const id = 'framelab@thorvision-framelab-2646740e6c36';
const marketplace = 'thorvision-framelab-2646740e6c36';
// The address the retired plugin saved in its options; setup reads past it and never uses it.
const pluginDevice = 'http://10.1.2.3:8000/framelab';
// A copy of the shape found in a real user settings file with the plugin enabled.
const legacySettings = (extra = {}) => pretty({
  theme: 'dark',
  enabledPlugins: { 'other@market': true, [id]: true },
  extraKnownMarketplaces: { [marketplace]: { source: { source: 'directory', path: 'C:/old/marketplace' } } },
  pluginConfigs: { [id]: { options: { bridge_dir: 'C:/old/bridge', device_url: pluginDevice, workspace: 'C:/old/project' } } },
  ...extra,
});

function fixture(t, agent, scope) {
  const root = temp('framelab-legacy-plugin-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(project);
  const bundle = rootBundle(join(root, 'package'), 'legacy').root;
  const claudeDir = join(home, '.claude');
  const user = scope === 'user';
  const args = ['--agent', agent, '--scope', scope, '--home', home, ...(user ? [] : ['--workspace', project])];
  const run = (...extra) => node(join(bundle, 'install-framelab.mjs'), [...args, '--quiet', ...extra], {}, project);
  const config = agent === 'codex' ? join(user ? home : project, '.codex', 'config.toml') : user ? join(home, '.claude.json') : join(project, '.mcp.json');
  const receipt = user ? join(home, '.thorvision', 'installations', agent + '.json') : join(project, '.thorvision', 'framelab-distribution.json');
  return { root, home, project, bundle, claudeDir, run, config, receipt, userSettings: join(claudeDir, 'settings.json'),
    projectSettings: join(project, '.claude', 'settings.json'), localSettings: join(project, '.claude', 'settings.local.json') };
}
const backups = path => existsSync(dirname(path)) ? readdirSync(dirname(path)).filter(name => name.startsWith(path.split(/[\\/]/).pop() + '.before-framelab-')) : [];
const preflight = ctx => {
  const result = ctx.run('--preflight');
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};
const withoutPlugin = text => { const value = JSON.parse(text); delete value.enabledPlugins[id]; return value; };
const sortKeys = value => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;

test('Claude user scope: lists the user-scope plugin, stops when declined, then disables it with the Claude CLI', t => {
  const ctx = fixture(t, 'claude', 'user');
  write(ctx.claudeDir, { 'settings.json': legacySettings() });
  const original = readFileSync(ctx.userSettings, 'utf8');
  const review = preflight(ctx);
  assert.deepEqual(review.legacyPlugins, [{ id, scope: 'user', label: 'Disable old FrameLab plugin (user scope)' }]);
  assert.ok(!JSON.stringify(review).includes('10.1.2.3'), 'preflight never reports the device address');

  const declined = ctx.run('--claude', fakeClaude);
  assert.notEqual(declined.status, 0);
  assert.match(declined.stderr, /Setup stopped without changes\. The old FrameLab plugin is still enabled for Claude Code \(user scope\)/);
  assert.equal(readFileSync(ctx.userSettings, 'utf8'), original);
  assert.ok(!existsSync(ctx.config) && !existsSync(ctx.receipt));
  assert.deepEqual(backups(ctx.userSettings), []);

  const migrated = ctx.run('--claude', fakeClaude, '--disable-legacy-plugins');
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.deepEqual(calls(ctx.claudeDir), [['plugin', 'disable', id, '--scope', 'user', '--json']]);
  const settings = readJson(ctx.userSettings);
  assert.equal(settings.enabledPlugins[id], false);
  assert.deepEqual(sortKeys(withoutPlugin(readFileSync(ctx.userSettings, 'utf8'))), sortKeys(withoutPlugin(original)));
  const [backup] = backups(ctx.userSettings);
  assert.equal(readFileSync(join(ctx.claudeDir, backup), 'utf8'), original);
  const entry = readJson(ctx.config).mcpServers.framelab;
  assert.ok(!entry.args.includes('--device-url'), 'no address is passed to the MCP server');
  assert.ok(![ctx.config, ctx.receipt].some(path => readFileSync(path, 'utf8').includes('10.1.2.3')), 'the plugin address is not carried over');
  const receipt = readJson(ctx.receipt);
  assert.deepEqual(receipt.legacyPluginsDisabled.map(({ ids, scope, method }) => ({ ids, scope, method })),
    [{ ids: [id], scope: 'user', method: 'claude-cli' }]);
  assert.deepEqual(preflight(ctx).legacyPlugins, []);

  // Already migrated: repeating setup, with or without approval, changes nothing.
  const snapshot = [ctx.userSettings, ctx.config, ctx.receipt].map(path => readFileSync(path, 'utf8'));
  for (const extra of [['--disable-legacy-plugins'], []]) {
    const repeat = ctx.run('--claude', fakeClaude, ...extra);
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.deepEqual([ctx.userSettings, ctx.config, ctx.receipt].map(path => readFileSync(path, 'utf8')), snapshot);
  }
  assert.equal(backups(ctx.userSettings).length, 1);
  assert.equal(calls(ctx.claudeDir).length, 1);
});

test('Claude project scope: disables the plugin in user, project and local settings, editing JSON when no CLI is available', t => {
  const ctx = fixture(t, 'claude', 'project');
  write(ctx.claudeDir, { 'settings.json': legacySettings() });
  write(ctx.project, { '.claude/settings.json': pretty({ permissions: { allow: ['Bash(ls)'] }, enabledPlugins: { [id]: true } }),
    '.claude/settings.local.json': pretty({ enabledPlugins: { 'framelab@thorvision-experimental': true, keep: true } }) });
  const originals = [ctx.userSettings, ctx.projectSettings, ctx.localSettings].map(path => readFileSync(path, 'utf8'));
  assert.deepEqual(preflight(ctx).legacyPlugins.map(item => item.label), [
    'Disable old FrameLab plugin (user scope)', 'Disable old FrameLab plugin (project scope)', 'Disable old FrameLab plugin (local project settings)']);
  const declined = ctx.run('--claude', 'none');
  assert.notEqual(declined.status, 0);
  assert.match(declined.stderr, /user scope, project scope, local project settings/);
  assert.deepEqual([ctx.userSettings, ctx.projectSettings, ctx.localSettings].map(path => readFileSync(path, 'utf8')), originals);
  assert.ok(!existsSync(ctx.config));

  const result = ctx.run('--claude', 'none', '--disable-legacy-plugins');
  assert.equal(result.status, 0, result.stderr);
  // A minimal edit keeps every other key and its order.
  assert.equal(readFileSync(ctx.userSettings, 'utf8'), originals[0].replace(`"${id}": true`, `"${id}": false`));
  assert.equal(readFileSync(ctx.projectSettings, 'utf8'), originals[1].replace(`"${id}": true`, `"${id}": false`));
  assert.equal(readFileSync(ctx.localSettings, 'utf8'), originals[2].replace('"framelab@thorvision-experimental": true', '"framelab@thorvision-experimental": false'));
  for (const path of [ctx.userSettings, ctx.projectSettings, ctx.localSettings]) assert.equal(backups(path).length, 1, path);
  assert.ok(readJson(ctx.config).mcpServers.framelab);
  assert.deepEqual(readJson(ctx.receipt).legacyPluginsDisabled.map(item => [item.scope, item.method]),
    [['user', 'settings-edit'], ['project', 'settings-edit'], ['local', 'settings-edit']]);
  const repeat = ctx.run('--claude', 'none');
  assert.equal(repeat.status, 0, repeat.stderr);
  for (const path of [ctx.userSettings, ctx.projectSettings, ctx.localSettings]) assert.equal(backups(path).length, 1, path);
});

test('Claude keeps settings intact when the CLI changes anything else, and falls back to a minimal edit', t => {
  const ctx = fixture(t, 'claude', 'user');
  write(ctx.claudeDir, { 'settings.json': legacySettings() });
  const original = readFileSync(ctx.userSettings, 'utf8');
  const result = node(join(ctx.bundle, 'install-framelab.mjs'),
    ['--agent', 'claude', '--scope', 'user', '--home', ctx.home, '--quiet', '--claude', fakeClaude, '--disable-legacy-plugins'],
    { FAKE_CLAUDE_DISABLE: 'extra' }, ctx.project);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(ctx.userSettings, 'utf8'), original.replace(`"${id}": true`, `"${id}": false`));
  assert.equal(readJson(ctx.receipt).legacyPluginsDisabled[0].method, 'settings-edit');
});

test('Claude user scope registers MCP after the Claude CLI also rewrote the global configuration', t => {
  const ctx = fixture(t, 'claude', 'user');
  write(ctx.claudeDir, { 'settings.json': legacySettings() });
  write(ctx.home, { '.claude.json': pretty({ numStartups: 4, mcpServers: { other: { command: 'other' } } }) });
  const result = node(join(ctx.bundle, 'install-framelab.mjs'),
    ['--agent', 'claude', '--scope', 'user', '--home', ctx.home, '--quiet', '--claude', fakeClaude, '--disable-legacy-plugins'],
    { FAKE_CLAUDE_GLOBAL: ctx.config }, ctx.project);
  assert.equal(result.status, 0, result.stderr);
  const document = readJson(ctx.config);
  assert.equal(document.numStartups, 5, 'the CLI change is kept');
  assert.deepEqual(document.mcpServers.other, { command: 'other' });
  assert.ok(document.mcpServers.framelab);
  assert.equal(readJson(ctx.userSettings).enabledPlugins[id], false);
  assert.equal(readJson(ctx.receipt).legacyPluginsDisabled[0].method, 'claude-cli');
});

test('Claude user scope migrates a plugin registered for another project and stays idempotent', t => {
  const ctx = fixture(t, 'claude', 'user');
  const other = join(ctx.root, 'other-project');
  write(ctx.claudeDir, { 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { [id]: [{ scope: 'local', projectPath: other }] } }) });
  assert.deepEqual(preflight(ctx).legacyPlugins.map(item => item.label), [`Disable old FrameLab plugin (local project settings: ${other})`]);
  const result = ctx.run('--claude', 'none', '--disable-legacy-plugins');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(join(other, '.claude', 'settings.local.json')), { enabledPlugins: { [id]: false } });
  assert.deepEqual(preflight(ctx).legacyPlugins, []);
  assert.equal(ctx.run('--claude', 'none').status, 0);
});

for (const scope of ['user', 'project']) {
  test(`Codex ${scope} scope is unaffected by an enabled Claude plugin`, t => {
    const ctx = fixture(t, 'codex', scope);
    write(ctx.claudeDir, { 'settings.json': legacySettings() });
    write(ctx.project, { '.claude/settings.json': pretty({ enabledPlugins: { [id]: true } }) });
    const originals = [ctx.userSettings, ctx.projectSettings].map(path => readFileSync(path, 'utf8'));
    assert.deepEqual(preflight(ctx).legacyPlugins, []);
    const result = ctx.run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(projectEntry(ctx.config));
    assert.deepEqual([ctx.userSettings, ctx.projectSettings].map(path => readFileSync(path, 'utf8')), originals);
    assert.ok(!readJson(ctx.receipt).legacyPluginsDisabled);
  });
}
