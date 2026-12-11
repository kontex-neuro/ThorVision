import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { isIP } from 'node:net';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { bundleRoot, sha256, verifyBundle } from './verify-bundle.mjs';
import { LEGACY_SKILL_IDS, applyScope, claudeConfigDir, disableLegacyPlugins, findClaudeCli, findLegacyPlugins, hostPlan, removeLegacySkills, reviewLegacySkills, installationReceipt, legacyPluginDeviceUrl, legacyUserOwnership, projectReceipt, projectReceipts, readRecord, readText } from './standalone-scope.mjs';

import { writeConfig } from './codex/codex-config.mjs';

let quiet = false;
const progress = message => { if (!quiet) console.log(message); };
const pretty = value => JSON.stringify(value, null, 2) + '\n';
// Migration records accumulate. JSON omits an undefined field, so a repeat without changes writes the same bytes.
const history = (old, fresh) => fresh?.length ? [...(Array.isArray(old) ? old : []), ...fresh] : Array.isArray(old) && old.length ? old : undefined;
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const DEFAULT_DEVICE_URL = 'http://192.168.177.100:8000/framelab';
const usage = 'node install-framelab.mjs --agent codex|opencode|gemini|claude [--workspace ABSOLUTE_FOLDER] [--device-url URL] [--scope project|user] [--check-device] [--preflight] [--disable-legacy-plugins] [--remove-legacy-skills all|ID,...]';

function options(args) {
  const result = {};
  const booleans = new Set(['check-device', 'replace-skill', 'help', 'quiet', 'preflight', 'disable-legacy-plugins']);
  const allowed = new Set([...booleans, 'agent', 'workspace', 'device-url', 'claude-mode', 'claude-scope', 'home', 'prefix', 'claude', 'claude-config-dir', 'codex-scope', 'scope', 'remove-legacy-skills']);
  for (let index = 0; index < args.length; index++) {
    const key = args[index].replace(/^--/, '');
    if (!args[index].startsWith('--') || !allowed.has(key)) throw new Error(`Unknown option: ${args[index]}\n${usage}`);
    if (booleans.has(key)) result[key] = true;
    else {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
      result[key] = args[++index];
    }
  }
  return result;
}

function deviceAddress(value) {
  const url = new URL(value);
  const octets = url.hostname.split('.').map(Number);
  const local = isIP(url.hostname) === 4 && (octets[0] === 127 || octets[0] === 10 ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 169 && octets[1] === 254));
  if (!local || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !['/framelab', '/analytics'].includes(url.pathname)) {
    throw new Error('Use the current private IPv4 camera API ending in /framelab. Ask the device administrator for its address.');
  }
  return url.href.replace(/\/$/, '');
}

function run(script, args, settings = {}) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit', windowsHide: true, ...settings });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Installation stopped at ${script.split(/[\\/]/).pop()}. Review the error above; completed runtime files remain available for retry.`);
}

function verifyDependencies(prefix, runtime) {
  const lock = readJson(join(runtime, 'dependency-lock.json'));
  let checked = 0;
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name) continue;
    const candidates = [join(prefix, name, 'package.json'), join(runtime, name, 'package.json')];
    const path = candidates.find(candidate => existsSync(candidate));
    if (!path || readJson(path).version !== entry.version) throw new Error(`Installed dependency differs from the release lock: ${name}`);
    checked++;
  }
  return checked;
}

try {
  const flags = options(process.argv.slice(2));
  quiet = !!flags.quiet;
  if (flags.help) { console.log(usage); process.exit(0); }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Install Node.js 22 or newer with npm, then retry.');
  const agent = flags.agent;
  if (!['codex', 'opencode', 'gemini', 'claude'].includes(agent)) throw new Error(usage);
  if (flags['claude-mode'] === 'mod') throw new Error('The native Claude mod is retired. Choose --agent claude --scope project or --scope user for standalone MCP and skills.');
  if (flags['claude-mode'] && (agent !== 'claude' || flags['claude-mode'] !== 'skill')) throw new Error('Choose --agent claude for standalone Claude skills.');
  // Old native-mod commands approved for removal: ids from --preflight, or all.
  const removeSkills = new Set(flags['remove-legacy-skills'] ? flags['remove-legacy-skills'].split(',') : []);
  if (removeSkills.size && agent !== 'claude') throw new Error('--remove-legacy-skills applies to --agent claude.');
  for (const id of removeSkills) if (id !== 'all' && !LEGACY_SKILL_IDS.test(id)) throw new Error('Unknown old command for --remove-legacy-skills: ' + id);
  if (flags['codex-scope'] && agent !== 'codex' || flags['claude-scope'] && agent !== 'claude') throw new Error('Choose the scope for the selected agent.');
  if (flags.scope && (flags['codex-scope'] || flags['claude-scope'])) throw new Error('Use one scope option.');
  if (flags.workspace && !isAbsolute(flags.workspace)) throw new Error('--workspace requires an absolute project directory.');
  const scoped = ['codex','claude'].includes(agent);
  const legacyBoth = flags['codex-scope'] === 'both';
  const selected = flags.scope || flags['claude-scope'] || flags['codex-scope'];
  if (selected && !['project','user'].includes(selected) && !legacyBoth) throw new Error('Choose --scope project or --scope user. Native Claude local scope has been retired.');
  if (!scoped && selected === 'user') throw new Error('User scope supports Codex and Claude.');
  const home = resolve(flags.home || homedir());
  const user = selected === 'user';
  if (user && flags.workspace) throw new Error('User scope follows the active project. Omit --workspace, or choose --scope project.');
  if (!user && !flags.workspace) throw new Error('Choose an absolute project folder with --workspace for project scope.');
  const workspace = user ? undefined : resolve(flags.workspace);
  const receiptPath = installationReceipt(home,agent,workspace);
  const receiptOriginal = readText(receiptPath);
  const previous = readRecord(receiptPath);
  if (previous.schema !== undefined && previous.schema !== 'thorvision.framelab-installation/1') throw new Error('Unrecognized FrameLab installation receipt: ' + receiptPath);
  const hostReceiptPath = workspace ? projectReceipt(workspace, agent) : receiptPath;
  const hostReceiptOriginal = workspace ? readText(hostReceiptPath) : receiptOriginal;
  const recorded = workspace ? projectReceipts(workspace, agent)[0] || {} : previous;
  const scope = selected || (agent === 'codex' && recorded.codexScope === 'both' ? 'both' : 'project');
  const legacy = user && agent === 'codex' && !recorded.registration ? legacyUserOwnership(home, !!flags.home) : {};
  const claudeDir = agent === 'claude' && claudeConfigDir(home, !!flags.home, flags['claude-config-dir']);
  if (flags.preflight) {
    // Read-only review for FrameLab Setup: the changes setup needs approved. Device addresses are never reported.
    const plugins = claudeDir ? findLegacyPlugins(claudeDir, workspace, user) : [];
    const skills = claudeDir ? reviewLegacySkills(claudeDir, workspace, plugins) : {remove:[], kept:[]};
    console.log(JSON.stringify({schema:'thorvision.framelab-preflight/1', agent, scope:selected || 'project',
      legacyPlugins:plugins.map(({id, scope, label}) => ({id, scope, label})),
      legacySkills:skills.remove.map(({id, scope, command, label}) => ({id, scope, command, label})),
      keptSkills:skills.kept.map(({id, scope, command, label}) => ({id, scope, command, label}))}));
    process.exit(0);
  }
  // The retired Claude plugin saved the device address in its options; reuse it only when it is still a valid address.
  let pluginDevice;
  try { pluginDevice = claudeDir && legacyPluginDeviceUrl(claudeDir, workspace) && deviceAddress(legacyPluginDeviceUrl(claudeDir, workspace)); }
  catch { pluginDevice = undefined; }
  const deviceUrl = deviceAddress(flags['device-url'] || recorded.deviceUrl || legacy.deviceUrl || pluginDevice || DEFAULT_DEVICE_URL);
  const distribution = verifyBundle();
  const kit = join(bundleRoot,'runtime-kit');
  const release = readJson(join(kit,'release-manifest.json'));
  const prefix = resolve(flags.prefix || join(home,'.thorvision','runtimes',release.sha256.slice(0,16)));
  const runtime = join(prefix,'node_modules','@kontex','thorvision-framelab');
  const cli = join(runtime,'bin','thorvision-framelab.mjs');
  const planArgs = {agent,scope,workspace,home,isolated:!!flags.home,configDir:flags['claude-config-dir'],
    runtime,deviceUrl,previous:recorded,legacy,disablePlugins:!!flags['disable-legacy-plugins'],
    claudeCli:agent === 'claude' && flags['disable-legacy-plugins'] ? findClaudeCli(flags.claude) : null};
  // Plan before installing the runtime so that conflicts, and an unapproved plugin migration, stop without changes.
  const plan = scoped && hostPlan(planArgs);
  progress('1/4 Verify the release and install the runtime from bundled dependencies.');
  const cache = join(home, '.thorvision', 'npm-cache', release.sha256.slice(0, 16));
  mkdirSync(cache, { recursive: true });
  cpSync(join(bundleRoot, 'dependencies', '_cacache'), join(cache, '_cacache'), { recursive: true });
  const npmrc = join(cache, 'installation.npmrc');
  writeFileSync(npmrc, 'offline=true\nignore-scripts=true\naudit=false\nfund=false\nupdate-notifier=false\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_(cache|offline|userconfig|ignore_scripts|audit|fund|update_notifier)$/i.test(key)));
  Object.assign(env, { npm_config_cache: cache, npm_config_offline: 'true', npm_config_userconfig: npmrc, npm_config_ignore_scripts: 'true', npm_config_update_notifier: 'false' });
  run(join(kit, 'install.mjs'), ['--artifact', join(kit, release.artifact), '--sha256', release.sha256, '--prefix', prefix], { env });
  const dependenciesChecked = verifyDependencies(prefix, runtime);
  const { validateDeviceUrl } = await import(pathToFileURL(join(runtime, 'dist', 'device-url.js')).href);
  validateDeviceUrl(deviceUrl);

  progress('2/4 Register FrameLab MCP and portable skills.');
  let details = {};
  let migration = {};
  if (scoped) {
    const legacyPluginsDisabled = plan.legacyPlugins?.length ? disableLegacyPlugins(plan.legacyPlugins, plan.claudeDir, plan.claudeCli) : [];
    // Claude Code, including its CLI, also rewrites its global configuration. Plan the registration again
    // against the files as they are now, immediately before writing.
    const current = hostPlan(planArgs);
    if (current.legacyPlugins?.length) throw new Error('The old FrameLab plugin is still enabled after setup disabled it ('
      + current.legacyPlugins.map(item => item.label).join('; ') + '). Review Claude settings, then retry.');
    details = applyScope(current,{agent,workspace,runtime,deviceUrl,previous:recorded,replace:flags['replace-skill']});
    // Remove only the old mod commands the user approved; edited or still-used copies stay and are reported.
    const old = current.oldClaudeSkills || {remove:[], kept:[]};
    const approved = old.remove.filter(copy => removeSkills.has('all') || removeSkills.has(copy.id));
    const result = approved.length ? removeLegacySkills(approved, current.claudeDir) : {removed:[], kept:[]};
    const kept = [...old.kept.map(({scope, command, path, reason}) => ({scope, command, path, reason})), ...result.kept];
    for (const item of result.removed) progress('Removed old ' + item.command + ' command (' + item.scope + ' scope); backup: ' + item.backup);
    for (const item of kept) progress('Kept old ' + item.command + ' command (' + item.scope + ' scope, ' + item.reason + '): ' + item.path);
    migration = {legacyPluginsDisabled, legacySkillsRemoved:result.removed, legacySkillsKept:kept};
  }
  else run(cli,['setup','--agent',agent,'--workspace',workspace,'--device-url',deviceUrl,'--home',home,...(flags['replace-skill'] ? ['--replace-skill'] : [])]);
  progress('3/4 Check the MCP connection, SDK and local control panel.');
  const checkWorkspace = workspace || mkdtempSync(join(tmpdir(),'framelab-setup-check-'));
  try {
    run(cli,['doctor','--workspace',checkWorkspace,'--device-url',deviceUrl,'--json',...(flags['check-device'] ? [] : ['--offline'])]);
  } finally { if (!workspace) rmSync(checkWorkspace,{recursive:true,force:true}); }
  const receipt = { schema:'thorvision.framelab-installation/1', distributionVersion:distribution.version, agent, scope,
    ...(agent === 'claude' ? {claudeMode:'skill',claudeScope:scope} : {}),
    ...(agent === 'codex' ? {codexScope:scope} : {}), ...(workspace ? {workspace} : {}), deviceUrl,
    runtime,runtimeArtifactSha256:release.sha256,dependenciesChecked,...details,
    // Fixed order; a repeat after migration keeps the record of the original migration and removals.
    legacyPluginsDisabled:history(recorded.legacyPluginsDisabled, migration.legacyPluginsDisabled),
    legacySkillsRemoved:history(recorded.legacySkillsRemoved, migration.legacySkillsRemoved),
    legacySkillsKept:migration.legacySkillsKept?.length ? migration.legacySkillsKept : undefined,
    checks:{local:'passed',device:flags['check-device'] ? 'passed' : 'not-checked',provider:'not-checked'} };
  // Keep the replaced runtime identity; its files stay installed for recovery.
  if (recorded.runtimeArtifactSha256 && recorded.runtimeArtifactSha256 !== release.sha256)
    receipt.previousInstallation = { distributionVersion: recorded.distributionVersion, runtime: recorded.runtime, runtimeArtifactSha256: recorded.runtimeArtifactSha256 };
  else if (recorded.previousInstallation) receipt.previousInstallation = recorded.previousInstallation;
  if (workspace) writeConfig({path:hostReceiptPath, original:hostReceiptOriginal, text:pretty(receipt)});
  writeConfig({path:receiptPath, original:receiptOriginal, text:pretty(receipt)});
  progress('4/4 Local setup passed. Open your agent in the project where you want to work and ask it to open FrameLab.');
  progress(scope === 'user' ? 'Scope: current user. FrameLab follows the project directory supplied by the host.' : 'Project: ' + workspace);
  progress('Device: ' + (flags['check-device'] ? 'read-only connection checks passed' : 'not checked') + '.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
