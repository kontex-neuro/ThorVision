#!/usr/bin/env node
// Install, upgrade, repeat or restore the FrameLab Claude Code mod for one workspace.
//
// Identity is stable per workspace: marketplace `thorvision-framelab-<workspace id>`
// and plugin `framelab@<marketplace>`. Each release keeps a digest-named persistent
// marketplace under WORKSPACE/.thorvision/claude-mod/. Upgrades re-point the existing
// receipt-owned marketplace through `claude plugin marketplace add` (which keeps the
// installed plugin and its options), then refresh Claude's plugin cache through
// `claude plugin uninstall --keep-data` + `claude plugin install --config`, because a
// same-version `claude plugin update` keeps the stale cached bytes. Success requires
// the exact plugin bytes at the CLI-reported installPath, the saved configuration and
// an enabled plugin. `claude plugin marketplace remove` is never used: it cascades to
// the plugin and deletes its saved options.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { ALIAS_SOURCE, ROOT_SKILL, closeLocation, installAliasSkill, installCloseSkill, installStartupSkill, planAliasSkill, planCloseSkill,
  planStartupSkill, removeAliasSkill, removeCloseSkill, removeStartupSkill } from './startup-skill.mjs';

const addon = dirname(fileURLToPath(import.meta.url));
const pretty = value => JSON.stringify(value, null, 2) + '\n';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const RECEIPT_SCHEMA = 'thorvision.claude-mod-install/1';
const JOURNAL_SCHEMA = 'thorvision.claude-mod-transition/1';
const PLUGIN = 'framelab';
const LEGACY_PLUGIN = 'thorvision-framelab';
const pluginName = id => id.split('@')[0];
// The device is reached only through ThorVision Desktop; the mod takes no address. Receipts and plugin
// options saved by earlier releases may carry one: it is read without error and dropped.
const LEGACY_ADDRESS_OPTION = '--device-url';
const ADDRESS_REFUSED = 'FrameLab no longer needs a device address: ThorVision Desktop connects to the device.';
const withoutAddress = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { deviceUrl: _record, device_url: _option, ...rest } = value;
  return rest;
};
const comparable = path => { const value = resolve(path); return process.platform === 'win32' ? value.toLowerCase() : value; };
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && b !== '' && comparable(a) === comparable(b);
const inside = (child, parent) => comparable(child).startsWith(comparable(parent) + sep);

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

function treeDifference(actual, expected) {
  const names = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort();
  return names.filter(name => actual[name] !== expected[name]);
}

function options(args) {
  const result = {};
  const booleans = new Set(['restore-previous']);
  const allowed = new Set([...booleans, 'runtime', 'workspace', 'config-dir', 'claude', 'scope']);
  const usage = 'Use --runtime PACKAGE_ROOT --workspace ABSOLUTE_PATH [--config-dir DIR] [--claude EXECUTABLE] [--scope local|project|user], or --restore-previous --workspace ABSOLUTE_PATH [--config-dir DIR] [--claude EXECUTABLE].';
  for (let n = 0; n < args.length; n++) {
    const flag = args[n], key = flag.slice(2);
    if (flag === LEGACY_ADDRESS_OPTION) throw new Error(ADDRESS_REFUSED);
    if (!flag.startsWith('--') || !allowed.has(key)) throw new Error(usage);
    if (booleans.has(key)) { result[key] = true; continue; }
    if (!args[n + 1] || args[n + 1].startsWith('--')) throw new Error(usage);
    result[key] = args[++n];
  }
  const required = result['restore-previous'] ? ['workspace'] : ['runtime', 'workspace'];
  for (const key of required) if (!isAbsolute(result[key] || '')) throw new Error(`--${key} must be an absolute path.`);
  if (result['config-dir'] && !isAbsolute(result['config-dir'])) throw new Error('--config-dir must be an absolute path.');
  if (result.scope && !['local', 'project', 'user'].includes(result.scope)) throw new Error('--scope must be local, project, or user.');
  return result;
}

function saved(path, text, backup = true) {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  const id = `${process.pid}-${process.hrtime.bigint()}`;
  const staging = `${path}.framelab-${id}.tmp`;
  try {
    writeFileSync(staging, text, { encoding: 'utf8', flag: 'wx' });
    if (backup && existsSync(path)) cpSync(path, `${path}.before-framelab-${id}.bak`);
    renameSync(staging, path);
  } finally { rmSync(staging, { force: true }); }
}

function claudeCli(executable, environment, workspace) {
  // A JavaScript executable is run by this Node.js (used for offline CLI fakes in tests).
  const viaNode = /\.(?:mjs|cjs|js)$/i.test(executable);
  return function run(args, { cwd = workspace, allowFailure = false } = {}) {
    const result = spawnSync(viaNode ? process.execPath : executable, viaNode ? [executable, ...args] : args,
      { cwd, env: environment, encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
    const failed = result.error || result.status !== 0;
    if (failed && !allowFailure)
      throw new Error(`Claude Code command failed (claude ${args.slice(0, 3).join(' ')}): ${result.error?.message || result.stderr.trim() || result.stdout.trim()}`);
    return { ok: !failed, stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim() };
  };
}

const jsonOut = (run, args) => JSON.parse(run(args).stdout);
const marketplaceSource = item => item?.path || item?.installLocation || item?.source?.path || (typeof item?.source === 'string' && item.source !== 'directory' ? item.source : undefined);

function pluginSourceDir(marketplace, name = PLUGIN) {
  const manifest = readJson(join(marketplace, '.claude-plugin/marketplace.json'));
  const entry = manifest.plugins?.find(item => item.name === name);
  if (!entry || typeof entry.source !== 'string') throw new Error(`The FrameLab marketplace at ${marketplace} has no local ${name} plugin entry.`);
  const dir = resolve(marketplace, entry.source);
  if (!inside(dir, marketplace)) throw new Error('The FrameLab marketplace plugin source escapes its marketplace.');
  return { manifest, entry, dir };
}

// A marketplace source is ours only when it is a digest-named folder under this
// workspace's .thorvision/claude-mod and declares this workspace's marketplace name.
function ownedMarketplace(path, workspace, marketplaceName, recordedTreeSha256, sourceSha256, name) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  const root = join(workspace, '.thorvision', 'claude-mod');
  const parts = relative(root, resolve(path)).split(/[\\/]/);
  if (!inside(path, root) || parts.length !== 2 || !/^[a-f0-9]{16}$/.test(parts[0]) || parts[1] !== 'marketplace') return false;
  try {
    const { manifest } = pluginSourceDir(path, name);
    if (manifest.name !== marketplaceName || !sourceSha256 || parts[0] !== sourceSha256.slice(0, 16)) return false;
    const entries = tree(path);
    if (recordedTreeSha256) return hash(pretty(entries)) === recordedTreeSha256;
    // Candidate 2 recorded the portable tree hash before it renamed this manifest.
    const manifestPath = '.claude-plugin/marketplace.json';
    const portableName = readJson(join(addon, 'marketplace', manifestPath)).name;
    entries[manifestPath] = hash(pretty({ ...manifest, name: portableName }));
    return hash(pretty(entries)) === sourceSha256;
  } catch { return false; }
}

function pluginInputs(run, pluginId) {
  const result = run(['plugin', 'configure', pluginId, '--json'], { allowFailure: true });
  if (!result.ok) return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

function inputsMatch(configured, pluginId, inputs) {
  // A mod from an earlier release declared an address option; it is no longer supplied or compared.
  if (configured?.pluginId !== pluginId || configured.unconfigured?.some(name => name !== 'device_url')) return false;
  // Claude Code normalizes `directory` options (for example to forward slashes on Windows).
  return samePath(configured.inputs?.bridge_dir, inputs.bridge_dir) && samePath(configured.inputs?.workspace, inputs.workspace);
}

function relevantPlugins(list, pluginId, workspace) {
  return list.filter(item => item.id === pluginId && (!item.projectPath || samePath(item.projectPath, workspace)));
}

// Converge Claude Code on TARGET (a staged marketplace) for SCOPE with INPUTS.
// OWNED lists every marketplace source this workspace may move away from.
function converge({ run, scope, pluginId, marketplaceName, target, inputs, owned, workspace, journal, replacing }) {
  const steps = [];
  const record = step => {
    steps.push(step);
    if (journal) {
      journal.steps.push({ step, at: new Date().toISOString() });
      saved(journal.path, pretty(journal.value()), false);
    }
  };
  const source = pluginSourceDir(target, pluginName(pluginId)).dir;
  const expected = tree(source);
  const configured = jsonOut(run, ['plugin', 'marketplace', 'list', '--json']);
  const current = configured.find(item => item.name === marketplaceName);
  const currentSource = marketplaceSource(current);
  if (current && !samePath(currentSource, target) && !owned.some(path => samePath(path, currentSource)))
    throw new Error(`A different source (${currentSource ?? 'unknown'}) uses the FrameLab marketplace name ${marketplaceName}. It is not recorded by this workspace's FrameLab receipt; review it before reinstalling.`);
  const installed = jsonOut(run, ['plugin', 'list', '--json']);
  const conflicts = installed.filter(item => /^(?:thorvision-framelab|framelab)@/.test(item.id || item.name || '') && (item.id || item.name) !== pluginId
    && (!item.projectPath || samePath(item.projectPath, workspace)));
  const replaced = conflicts.find(item => item.id === replacing?.pluginId && item.scope === scope);
  const conflicting = conflicts.find(item => item !== replaced);
  if (conflicting) throw new Error(`Another FrameLab mod (${conflicting.id || conflicting.name}) is already installed. To upgrade it, run setup for its original FrameLab workspace and scope.`);
  if (replaced && (!samePath(currentSource, replacing.marketplace)
      || !inputsMatch(pluginInputs(run, replaced.id), replaced.id, replacing.inputs)))
    throw new Error('The existing FrameLab plugin source or configuration differs from this workspace’s receipt. Review it before migrating the plugin.');
  const ours = relevantPlugins(installed, pluginId, workspace);
  const otherScope = ours.find(item => item.scope !== scope);
  if (otherScope) throw new Error(`The FrameLab mod is installed in ${otherScope.scope} scope. Rerun with --claude-scope ${otherScope.scope}, or review its removal before changing scope.`);
  if (ours.length && !current) throw new Error(`${pluginId} is installed but its marketplace is not configured. Review \`claude plugin list --json\` before reinstalling.`);
  if (replaced) {
    journal?.begin();
    // Uninstall while the marketplace still declares the old name.
    run(['plugin', 'uninstall', replaced.id, '--scope', scope, '--keep-data', '--json']);
    record('previous-plugin-uninstalled-keep-data');
  }
  if (!current || !samePath(currentSource, target)) {
    journal?.begin();
    // Re-adding the same marketplace name re-points it and keeps installed plugins.
    run(['plugin', 'marketplace', 'add', target, '--scope', scope, '--json']);
    record(current ? 'marketplace-repointed' : 'marketplace-added');
    const after = jsonOut(run, ['plugin', 'marketplace', 'list', '--json']).find(item => item.name === marketplaceName);
    if (!samePath(marketplaceSource(after), target)) throw new Error('Claude Code did not point the FrameLab marketplace at the new release source.');
  }
  const plugin = ours[0];
  let cacheMatches = false;
  if (plugin?.installPath && existsSync(plugin.installPath)) {
    try { cacheMatches = treeDifference(tree(plugin.installPath), expected).length === 0; } catch { cacheMatches = false; }
  }
  const configArgs = ['--config', `bridge_dir=${inputs.bridge_dir}`, '--config', `workspace=${inputs.workspace}`];
  if (plugin && !cacheMatches) {
    journal?.begin();
    // Same-version updates keep the cached bytes; reinstall to refresh the cache.
    run(['plugin', 'uninstall', pluginId, '--scope', scope, '--keep-data', '--json']);
    record('plugin-uninstalled-keep-data');
  }
  if (!plugin || !cacheMatches) {
    journal?.begin();
    run(['plugin', 'install', pluginId, '--scope', scope, ...configArgs, '--json']);
    record('plugin-installed');
  } else if (!inputsMatch(pluginInputs(run, pluginId), pluginId, inputs)) {
    journal?.begin();
    run(['plugin', 'install', pluginId, '--scope', scope, ...configArgs, '--json']);
    record('plugin-configuration-updated');
  }
  if (plugin && cacheMatches && plugin.enabled === false) {
    const current = relevantPlugins(jsonOut(run, ['plugin', 'list', '--json']), pluginId, workspace).find(item => item.scope === scope);
    if (current?.enabled === false) {
      journal?.begin();
      run(['plugin', 'enable', pluginId, '--scope', scope, '--json']);
      record('plugin-enabled');
    }
  }
  // Verification: configuration, enabled with its MCP server, exact cached bytes.
  const configuredResult = pluginInputs(run, pluginId);
  if (!inputsMatch(configuredResult, pluginId, inputs))
    throw new Error('Claude Code did not save the expected runtime and workspace. Review the mod configuration.');
  const verified = jsonOut(run, ['plugin', 'list', '--json']);
  if (replaced && relevantPlugins(verified, replaced.id, workspace).length)
    throw new Error('Claude Code still reports the previous FrameLab plugin after migration.');
  const final = relevantPlugins(verified, pluginId, workspace).find(item => item.scope === scope);
  if (!final?.enabled || final.errors?.length || !final.mcpServers?.framelab)
    throw new Error('Claude Code did not load and enable the FrameLab mod with its MCP server. Review `claude plugin list --json` in this project.');
  if (!final.installPath || !existsSync(final.installPath)) throw new Error('Claude Code did not report an existing installPath for the FrameLab mod.');
  if (final.readFromFolder && !samePath(final.readFromFolder, source))
    throw new Error(`Claude Code reads the FrameLab mod from ${final.readFromFolder}, not from this release's marketplace.`);
  const difference = treeDifference(tree(final.installPath), expected);
  if (difference.length)
    throw new Error(`The FrameLab mod installed by Claude Code differs from this release (${difference.slice(0, 5).join(', ')}). Version alone is not accepted.`);
  return { steps, installPath: final.installPath, installedVersion: final.version, pluginTreeSha256: hash(pretty(expected)),
    nativeHooksSha256: hash(pretty(Object.fromEntries(Object.entries(expected).filter(([name]) => name.startsWith('hooks/'))))) };
}

function recoveryText(workspace, flags, mayRestore, operation) {
  const quote = value => JSON.stringify(value);
  const restore = ['node', quote(join(addon, 'install-claude-mod.mjs')), '--restore-previous', '--workspace', quote(workspace)];
  for (const flag of ['config-dir', 'claude']) if (flags[flag]) restore.push(`--${flag}`, quote(flags[flag]));
  if (operation === 'restore') return `Retry the interrupted restore with:\n  ${restore.join(' ')}`;
  return 'Rerun the same installer command to resume.' + (mayRestore ? ` To restore the previous mod, run:\n  ${restore.join(' ')}` : '');
}

function previousFromReceipt(receipt) {
  if (receipt?.schema !== RECEIPT_SCHEMA || !receipt.marketplace) return null;
  return { pluginId: receipt.pluginId, marketplace: receipt.marketplace, sourceSha256: receipt.sourceSha256, marketplaceTreeSha256: receipt.marketplaceTreeSha256,
    inputs: { bridge_dir: receipt.runtime, workspace: receipt.workspace }, receipt: withoutAddress(receipt) };
}

// ---- Bare skills outside the plugin namespace ----
// Older packages ship skills/start (/start-framelab), skills/close-framelab and skills/sidebar
// (aliased as /framelab) inside the plugin. Current packages ship only ROOT_SKILL beside
// .claude-plugin, outside plugin discovery; it is retained in the digest-named marketplace,
// so a restore never needs the original ZIP. Only skills the package actually ships are planned.
function packagedSkills(marketplace) {
  const plugin = pluginSourceDir(marketplace).dir;
  const present = path => (existsSync(path) ? path : undefined);
  const root = present(join(marketplace, ROOT_SKILL));
  return { start: present(join(plugin, 'skills/start/SKILL.md')), close: present(join(plugin, 'skills/close-framelab/SKILL.md')),
    alias: root || present(join(plugin, ALIAS_SOURCE)), rootAlias: Boolean(root) };
}

// A claim this workspace still holds: the receipt record, or one kept by an earlier release.
const RETAINED = 'retainedClaims';
const priorClaim = (prior, name) => prior?.[name] || prior?.[RETAINED]?.[name];
const LEGACY = { startupSkill: '/start-framelab', closeSkill: '/close-framelab', aliasSkill: '/framelab' };

// Plan before any Claude change, so a conflict fails without mutation.
function planBareSkills(skills, prior, { workspace, scope, configDir }) {
  return {
    startupSkill: skills.start && planStartupSkill(workspace, skills.start, priorClaim(prior, 'startupSkill')),
    closeSkill: skills.close && planCloseSkill({ scope, workspace, configDir, source: skills.close, previous: priorClaim(prior, 'closeSkill') }),
    aliasSkill: skills.alias && planAliasSkill({ scope, workspace, configDir, source: skills.alias, previous: priorClaim(prior, 'aliasSkill') }),
  };
}

// Once a workspace releases a shared close skill, its next install must still
// recognise the owners who kept it. A changed file remains a user conflict.
function sharedCloseOwnership(workspace, scope, configDir) {
  if (scope !== 'user') return undefined;
  try {
    const where = closeLocation(scope, workspace, configDir);
    const owner = JSON.parse(readFileSync(where.sidecar, 'utf8'));
    if (owner.schema !== 'thorvision.close-skill/1' || !Array.isArray(owner.workspaces)
        || !owner.workspaces.length || !owner.workspaces.every(item => typeof item === 'string' && item)) return undefined;
    if (owner.workspaces.some(item => samePath(item, workspace))) return { claim: { path: where.path, shared: true } };
    if (hash(readFileSync(where.path)) === owner.sha256) return { otherOwners: true };
  } catch { return undefined; }
}

function legacyPath(name, workspace, scope, configDir) {
  try {
    if (name === 'startupSkill') return join(workspace, '.claude/skills/start-framelab/SKILL.md');
    if (name === 'closeSkill') return closeLocation(scope, workspace, configDir).path;
  } catch { return undefined; }
  return undefined;
}

// Install planned skills; release claims on skills the package no longer ships. Edited,
// linked or still-shared copies are kept and reported; a kept claim stays in the receipt
// so a rerun retries it and a restore recognises it.
function applyBareSkills(receipt, plans, prior, { workspace, scope, configDir }) {
  for (const name of Object.keys(LEGACY)) { delete receipt[name]; delete receipt[name + 'Kept']; }
  delete receipt[RETAINED];
  delete receipt.legacyUnowned;
  const install = { startupSkill: installStartupSkill, closeSkill: installCloseSkill, aliasSkill: installAliasSkill };
  const release = { startupSkill: record => removeStartupSkill(record, workspace),
    closeSkill: record => removeCloseSkill(record, workspace, { scope, configDir }),
    aliasSkill: record => removeAliasSkill(record, workspace, { scope, configDir }) };
  for (const name of Object.keys(LEGACY)) {
    if (plans[name]) { receipt[name] = install[name](plans[name]); continue; }
    const sharedClose = name === 'closeSkill' ? sharedCloseOwnership(workspace, scope, configDir) : undefined;
    const record = priorClaim(prior, name) || sharedClose?.claim;
    if (record) {
      const outcome = release[name](record);
      if (outcome.removed || outcome.reason === 'absent') continue;
      receipt[name + 'Kept'] = outcome.reason;
      if (outcome.reason !== 'shared') (receipt[RETAINED] ||= {})[name] = record;
      continue;
    }
    if (sharedClose?.otherOwners) {
      receipt.closeSkillKept = 'shared';
      continue;
    }
    // Present but never recorded by this workspace (no receipt, another workspace or the user).
    const path = legacyPath(name, workspace, scope, configDir);
    if (path && existsSync(path)) (receipt.legacyUnowned ||= {})[name] = path;
  }
}

const KEPT_REASON = { modified: 'edited since installation', shared: 'still used by another FrameLab workspace', link: 'its path contains a link',
  busy: 'another installer held its lock; rerun to retry', 'path-mismatch': 'it is not at the recorded path', unreadable: 'it cannot be read',
  'invalid-owner': 'its ownership record is invalid' };

function nextText(skills, receipt) {
  const parts = [skills.rootAlias
    ? 'Restart Claude Code in this workspace, then type /framelab to open the camera sidebar in Desktop. Choose Open camera workspace for the web GUI or for video in Terminal. Close the sidebar or a browser tab with its own × to release that view’s previews.'
    : skills.alias
      ? 'Restart Claude Code in this workspace. Use /framelab to open the native pane and /close-framelab to close it. The plugin also supplies /framelab:sidebar. Direct I/O uses /framelab:digital-io.'
      : `Restart Claude Code in this workspace. Use /start-framelab to begin${skills.close ? ' and /close-framelab to leave authoring mode' : ''}. Direct I/O uses /framelab:digital-io.`];
  for (const name of Object.keys(LEGACY)) {
    const reason = receipt[name + 'Kept'];
    const path = receipt[RETAINED]?.[name]?.path;
    if (reason) parts.push(`Kept ${LEGACY[name]} (${KEPT_REASON[reason] || reason})${path ? `: ${path}` : ''}.`);
    if (receipt.legacyUnowned?.[name]) parts.push(`Not removed: ${LEGACY[name]} at ${receipt.legacyUnowned[name]} is not recorded as this workspace's FrameLab copy; review it and remove it if you no longer need it.`);
  }
  return parts.join(' ');
}

async function main() {
  const flags = options(process.argv.slice(2));
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or newer is required.');
  const workspace = resolve(flags.workspace);
  const environment = { ...process.env, ...(flags['config-dir'] ? { CLAUDE_CONFIG_DIR: resolve(flags['config-dir']) } : {}) };
  // The selected Claude config directory: --config-dir, then CLAUDE_CONFIG_DIR, then ~/.claude.
  const configDir = resolve(environment.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  const run = claudeCli(flags.claude || 'claude', environment, workspace);
  // A version check does not load the model, sign in, or contact the camera.
  const versionOutput = run(['--version'], { cwd: addon }).stdout;
  const version = versionOutput.match(/\b(\d+)\.(\d+)\.(\d+)\b/);
  if (!version) throw new Error(`Cannot read Claude Code version: ${versionOutput}`);
  const actual = version.slice(1).map(Number), minimum = [2, 1, 312];
  let acceptable = true;
  for (let n = 0; n < 3; n++) { if (actual[n] !== minimum[n]) { acceptable = actual[n] > minimum[n]; break; } }
  if (!acceptable) throw new Error('The FrameLab mod requires Claude Code 2.1.312 or newer.');

  const receiptPath = join(workspace, '.thorvision/claude-mod-install.json');
  const journalPath = join(workspace, '.thorvision/claude-mod-transition.json');
  const priorReceipt = existsSync(receiptPath) ? readJson(receiptPath) : null;
  if (priorReceipt && (priorReceipt.schema !== RECEIPT_SCHEMA || !samePath(priorReceipt.workspace, workspace)))
    throw new Error('The Claude mod receipt in this workspace is unsupported or belongs to another folder. Review it before reinstalling.');
  const journal = existsSync(journalPath) ? readJson(journalPath) : null;
  if (journal && journal.schema !== JOURNAL_SCHEMA) throw new Error('Unsupported Claude mod transition record; review it before reinstalling.');
  const workspaceId = hash(process.platform === 'win32' ? workspace.toLowerCase() : workspace).slice(0, 12);
  const marketplaceName = `thorvision-framelab-${workspaceId}`;
  const pluginId = `${PLUGIN}@${marketplaceName}`;
  const legacyId = `${LEGACY_PLUGIN}@${marketplaceName}`;
  const allowedIds = [pluginId, legacyId];
  if (priorReceipt && !allowedIds.includes(priorReceipt.pluginId))
    throw new Error('The Claude mod receipt records another plugin identity; review it before reinstalling.');
  if (journal && (journal.marketplaceName !== marketplaceName || !allowedIds.includes(journal.pluginId)))
    throw new Error('The Claude mod transition belongs to another plugin or workspace.');
  if (journal?.operation === 'restore' && !flags['restore-previous'])
    throw new Error(recoveryText(workspace, flags, true, 'restore'));
  const recordedScope = journal?.scope || priorReceipt?.scope;
  if (flags.scope && recordedScope && flags.scope !== recordedScope)
    throw new Error(`This workspace's FrameLab mod uses ${recordedScope} scope. Rerun with --claude-scope ${recordedScope}, or review its removal before changing scope.`);
  const scope = flags.scope || recordedScope || 'local';
  const recordId = record => record?.pluginId || record?.receipt?.pluginId || pluginId;
  const owns = record => record && allowedIds.includes(recordId(record))
    && ownedMarketplace(record.marketplace, workspace, marketplaceName, record.marketplaceTreeSha256, record.sourceSha256, pluginName(recordId(record)));
  const candidates = [priorReceipt, priorReceipt?.previous, journal?.from, journal?.to];
  const owned = candidates.filter(owns).map(record => record.marketplace);
  const replacement = (record, targetId) => {
    if (!record || recordId(record) === targetId) return undefined;
    if (!owns(record)) throw new Error('The previous FrameLab marketplace is missing or changed. The installer cannot verify ownership for the plugin rename.');
    return { ...record, pluginId: recordId(record) };
  };
  const transition = (from, to, operation) => {
    const state = { schema: JOURNAL_SCHEMA, startedAt: new Date().toISOString(), scope,
      pluginId: recordId(to), marketplaceName, from, to, operation,
      steps: journal?.steps || [], recovery: recoveryText(workspace, flags, !!from, operation) };
    let begun = false;
    return { path: journalPath, steps: state.steps, value: () => state,
      begin() { if (!begun) { begun = true; saved(journalPath, pretty(state), false); } }, get begun() { return begun; }, recovery: state.recovery };
  };
  const installTarget = (target, replacing, state) => {
    try {
      return converge({ run, scope, pluginId: recordId(target), marketplaceName, target: target.marketplace,
        inputs: target.inputs, owned, workspace, journal: state, replacing });
    } catch (error) {
      if (state?.begun || (state && journal)) {
        saved(journalPath, pretty({ ...state.value(), failedAt: new Date().toISOString(), error: error.message }), false);
        error.message += `\n${state.recovery}`;
      }
      throw error;
    }
  };

  if (flags['restore-previous']) {
    const resuming = journal?.operation === 'restore';
    const from = resuming ? journal.to : journal?.from || priorReceipt?.previous;
    if (!from?.marketplace || !from.inputs) throw new Error('No previous FrameLab mod is recorded for this workspace.');
    if (!owns(from))
      throw new Error(`The recorded previous FrameLab marketplace at ${from.marketplace} is missing or changed; it cannot be restored automatically.`);
    const restoredId = recordId(from);
    // Releases under the old plugin namespace did not export any bare skills.
    const skills = restoredId === legacyId ? {} : packagedSkills(from.marketplace);
    const plans = planBareSkills(skills, priorReceipt, { workspace, scope, configDir });
    const incumbent = resuming ? journal.from : journal?.to || previousFromReceipt(priorReceipt);
    const replacing = replacement(incumbent, restoredId);
    const state = replacing ? transition(incumbent, from, 'restore') : null;
    const result = installTarget(from, replacing, state);
    const restored = from.receipt ? { ...from.receipt } : { schema: RECEIPT_SCHEMA, pluginId: restoredId, marketplace: from.marketplace, workspace };
    restored.restoredAt = new Date().toISOString();
    restored.installPath = result.installPath;
    restored.pluginTreeSha256 = result.pluginTreeSha256;
    applyBareSkills(restored, plans, priorReceipt, { workspace, scope, configDir });
    if (restoredId !== legacyId) restored.next = nextText(skills, restored);
    saved(receiptPath, pretty(restored));
    if (existsSync(journalPath)) rmSync(journalPath);
    console.log(pretty({ restored: true, pluginId: restoredId, marketplace: from.marketplace, scope, steps: result.steps, installPath: result.installPath }));
    return;
  }

  const runtime = resolve(flags.runtime);
  const cli = join(runtime, 'bin/thorvision-framelab.mjs');
  if (!existsSync(cli) || !existsSync(join(runtime, 'dist/tools/server.js'))) throw new Error('The installed standalone FrameLab runtime is missing. Install the runtime first.');
  const verify = spawnSync(process.execPath, [cli, 'verify'], { encoding: 'utf8', windowsHide: true });
  if (verify.status !== 0) throw new Error(`Runtime verification failed: ${verify.stderr || verify.stdout}`);
  const existingMcp = join(workspace, '.mcp.json');
  if (existsSync(existingMcp)) {
    const servers = readJson(existingMcp).mcpServers;
    if (servers?.framelab || servers?.thorvision) throw new Error('A standalone FrameLab MCP entry already exists in this workspace. Review and remove that duplicate entry before installing the mod. Keep unrelated MCP entries.');
  }
  const source = join(addon, 'marketplace');
  const skills = packagedSkills(source);
  const plans = planBareSkills(skills, priorReceipt, { workspace, scope, configDir });
  const sourceTree = tree(source), digest = hash(pretty(sourceTree));
  const marketplace = join(workspace, '.thorvision/claude-mod', digest.slice(0, 16), 'marketplace');
  const manifest = readJson(join(source, '.claude-plugin/marketplace.json'));
  manifest.name = marketplaceName;
  const expectedMarketplace = { ...sourceTree, '.claude-plugin/marketplace.json': hash(pretty(manifest)) };
  // Keep a permanent source for Claude's marketplace cache after the ZIP is removed.
  if (!existsSync(marketplace)) {
    mkdirSync(dirname(marketplace), { recursive: true });
    const staging = mkdtempSync(marketplace + '.staging-');
    try {
      cpSync(source, staging, { recursive: true });
      writeFileSync(join(staging, '.claude-plugin/marketplace.json'), pretty(manifest));
      try { renameSync(staging, marketplace); }
      catch (error) { if (!existsSync(marketplace)) throw error; }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  if (JSON.stringify(tree(marketplace)) !== JSON.stringify(expectedMarketplace)) throw new Error('The managed Claude marketplace changed locally. Review it before reinstalling.');
  const marketplaceTreeSha256 = hash(pretty(expectedMarketplace));
  const inputs = { bridge_dir: runtime, workspace };
  const previous = samePath(priorReceipt?.marketplace, marketplace) ? priorReceipt?.previous || null
    : journal?.from && !samePath(journal.from.marketplace, marketplace) ? journal.from : previousFromReceipt(priorReceipt);
  const target = { pluginId, marketplace, sourceSha256: digest, marketplaceTreeSha256, inputs };
  const replacing = replacement(previous, pluginId);
  const result = installTarget(target, replacing, transition(previous, target, 'install'));
  const receipt = { schema: RECEIPT_SCHEMA, installed: true, pluginId, marketplace, marketplaceName, sourceSha256: digest, marketplaceTreeSha256,
    pluginTreeSha256: result.pluginTreeSha256, nativeHooksSha256: result.nativeHooksSha256, installPath: result.installPath,
    installedVersion: result.installedVersion, runtime, workspace, scope, claudeVersion: actual.join('.'), configurationChecked: true,
    ...(previous ? { previous: { pluginId: recordId(previous), marketplace: previous.marketplace, sourceSha256: previous.sourceSha256, marketplaceTreeSha256: previous.marketplaceTreeSha256,
      inputs: withoutAddress(previous.inputs), receipt: previous.receipt ? { ...withoutAddress(previous.receipt), previous: undefined } : undefined } } : {}),
    lastChange: result.steps.length ? result.steps : priorReceipt?.lastChange || 'none (already current)' };
  applyBareSkills(receipt, plans, priorReceipt, { workspace, scope, configDir });
  receipt.next = nextText(skills, receipt);
  saved(receiptPath, pretty(receipt));
  if (existsSync(journalPath)) rmSync(journalPath);
  console.log(pretty(receipt));
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
