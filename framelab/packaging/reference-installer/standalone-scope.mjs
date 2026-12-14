import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { sha256 } from './verify-bundle.mjs';
import { managedRegistration, planUserRegistration, samePath, writeConfig } from './codex/codex-config.mjs';
import { removeAliasSkill, removeCloseSkill, removeStartupSkill } from './legacy-skills.mjs';

export const pretty = value => JSON.stringify(value, null, 2) + '\n';
// The device is reached only through ThorVision Desktop. Earlier installers wrote this option and an
// address into MCP commands; such commands are still recognised as FrameLab's own when upgrading,
// and passing the option to the installer is refused.
export const LEGACY_ADDRESS_OPTION = '--device-url';
export const ADDRESS_REFUSED = 'FrameLab no longer needs a device address: ThorVision Desktop connects to the device.';
// Records written by earlier installers may carry an address; it is dropped, never reused.
export function withoutAddress(record) {
  if (!object(record)) return record;
  const { deviceUrl: _dropped, ...rest } = record;
  return rest;
}
export const readText = path => existsSync(path) ? readFileSync(path, 'utf8') : '';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function readRecord(path) {
  if (!existsSync(path)) return {};
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (!object(record)) throw new Error('Expected an object in ' + path);
  return record;
}
export function installationReceipt(home, agent, workspace) {
  return workspace ? join(workspace, '.thorvision', 'framelab-distribution.json')
    : join(home, '.thorvision', 'installations', agent + '.json');
}
export const projectReceipt = (workspace, agent) => join(workspace, '.thorvision', 'installations', agent + '.json');

// Earlier installers kept a single last-install receipt in each project and backed it up
// when installing another host. Read only receipts that belong to this host and project.
export function projectReceipts(workspace, agent) {
  const current = installationReceipt(null, agent, workspace);
  const scoped = projectReceipt(workspace, agent);
  const dir = dirname(current);
  if (!existsSync(dir)) return [];
  const backups = readdirSync(dir, {withFileTypes:true}).filter(file =>
    file.isFile() && /^framelab-distribution\.json\.before-framelab-[a-zA-Z0-9-]+\.bak$/.test(file.name))
    .map(file => join(dir, file.name)).map(path => ({path, time:statSync(path).mtimeMs}))
    .sort((a, b) => b.time - a.time);
  const receipts = [];
  for (const path of [current, scoped, ...backups.map(file => file.path)]) {
    let record;
    try { record = readRecord(path); }
    catch (error) {
      if (!path.endsWith('.bak')) throw error;
      continue;
    }
    if (record.schema === 'thorvision.framelab-installation/1' && record.agent === agent && samePath(record.workspace, workspace)) receipts.push(record);
    else if (path === scoped && existsSync(scoped)) throw new Error('The project installation receipt does not belong to this agent and project. Review ' + scoped);
  }
  return receipts;
}

const codexConfigDir = (home, isolated) => resolve(!isolated && process.env.CODEX_HOME || join(home,'.codex'));

export function legacyUserOwnership(home, isolated) {
  const path = join(codexConfigDir(home, isolated), 'config.toml');
  const current = managedRegistration(path);
  const args = current?.entry.args || [];
  // The old 'both' installer wrote this exact pinned command (with an address) and a digest in its project's receipt.
  if (![6, 8].includes(args.length) || args[1] !== 'serve' || args[2] !== '--workspace'
    || !isAbsolute(args[3]) || args[4] !== LEGACY_ADDRESS_OPTION || (args.length === 8 && args[6] !== '--camera')) return {};
  const workspace = args[3];
  const receipts = projectReceipts(workspace, 'codex').filter(receipt =>
    receipt.codexScope === 'both' && samePath(receipt.codexUser?.path, path) && receipt.codexUser.entrySha256 === current.entrySha256);
  if (!receipts.length) return {};
  const state = readRecord(join(workspace, '.thorvision', 'workspace.json'));
  return {
    digests: [current.entrySha256],
    skills: state.schema === 'thorvision.workspace/1' && samePath(state.workspace, workspace) ? state.managedSkills : {},
  };
}

const own = (o, key) => Object.hasOwn(o, key);
const entryKeys = ['framelab','thorvision'];
const entryHash = entry => sha256(JSON.stringify(entry));
const pluginId = id => /^(?:framelab|thorvision-framelab)@(?:thorvision-framelab(?:-.+)?|thorvision-experimental)$/.test(id);
const scopeLabels = {user:'user scope', project:'project scope', local:'local project settings'};

export function claudeConfigDir(home, isolated, configDir) {
  return resolve(configDir || (!isolated && process.env.CLAUDE_CONFIG_DIR) || join(home,'.claude'));
}
const settingsFiles = (configDir, project) => [['user', join(configDir,'settings.json')],
  ...(project ? [['project', join(project,'.claude','settings.json')], ['local', join(project,'.claude','settings.local.json')]] : [])];
const enabledIn = (path, id) => readRecord(path).enabledPlugins?.[id];
// Claude Code applies user, then project, then local settings; the last explicit value wins.
const effective = (files, id) => files.reduce((value, [, path]) => enabledIn(path, id) ?? value, undefined);

function stopForPlugins(plugins) {
  const where = [...new Set(plugins.map(item => scopeLabels[item.scope]))].join(', ');
  const ids = [...new Set(plugins.map(item => item.id))].join(', ');
  return new Error('Setup stopped without changes. The old FrameLab plugin is still enabled for Claude Code (' + where
    + ') and cannot run beside the standalone FrameLab MCP. To migrate, select "Disable old FrameLab plugin" in FrameLab Setup and try again,'
    + ' or rerun install-framelab.mjs with --disable-legacy-plugins. Plugin: ' + ids);
}

// Every settings file that keeps a native FrameLab plugin active for this installation.
export function findLegacyPlugins(configDir, workspace, userScope) {
  if (workspace && existsSync(join(workspace,'.thorvision','claude-mod-transition.json')))
    throw new Error('An unfinished native FrameLab migration is recorded in this project. Resolve it using its original installer before continuing.');
  const found = new Map();
  const add = (id, scope, path, project) => {
    const key = path + '\n' + id;
    if (!found.has(key)) found.set(key, {id, scope, path, ...(scope === 'user' ? {} : {project})});
  };
  const here = settingsFiles(configDir, workspace);
  const ids = new Set(here.flatMap(([, path]) => Object.keys(readRecord(path).enabledPlugins || {})).filter(pluginId));
  for (const id of ids) {
    if (effective(here, id) === false) continue;
    for (const [scope, path] of here) if (enabledIn(path, id) === true) add(id, scope, path, workspace);
  }
  const index = readRecord(join(configDir,'plugins','installed_plugins.json')).plugins || {};
  for (const [id, records] of Object.entries(index)) {
    if (!pluginId(id) || !Array.isArray(records)) continue;
    for (const record of records) {
      if (!object(record) || !(userScope || record.scope === 'user' || !record.projectPath || samePath(record.projectPath, workspace))) continue;
      const scope = ['project','local'].includes(record.scope) ? record.scope : 'user';
      const project = scope === 'user' ? workspace
        : typeof record.projectPath === 'string' && isAbsolute(record.projectPath) ? resolve(record.projectPath) : workspace;
      if (scope !== 'user' && !project) throw stopForPlugins([{id, scope}]);
      const files = settingsFiles(configDir, project);
      if (effective(files, id) === false) continue;
      const active = files.filter(([, path]) => enabledIn(path, id) === true);
      if (active.length) for (const [where, path] of active) add(id, where, path, project);
      else add(id, scope, files.find(([where]) => where === scope)[1], project);
    }
  }
  return [...found.values()].map(item => ({...item, label: 'Disable old FrameLab plugin (' + scopeLabels[item.scope]
    + (item.project && !samePath(item.project, workspace) ? ': ' + item.project : '') + ')'}));
}

export function findClaudeCli(choice) {
  if (choice === 'none') return null;
  if (choice) return resolve(choice);
  const windows = process.platform === 'win32';
  const folders = [...(process.env.PATH || '').split(delimiter), join(homedir(),'.local','bin')];
  for (const folder of folders.filter(Boolean)) {
    // Run only a native executable: Windows command scripts need a shell.
    const path = join(folder.replace(/^"|"$/g, ''), windows ? 'claude.exe' : 'claude');
    if (statSync(path, {throwIfNoEntry:false})?.isFile()) return path;
  }
  return null;
}

const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const withoutIds = (record, ids) => {
  const enabledPlugins = {...record.enabledPlugins};
  for (const id of ids) delete enabledPlugins[id];
  return JSON.stringify(canonical({...record, enabledPlugins}));
};
function replaceFile(path, text) {
  mkdirSync(dirname(path), {recursive:true});
  const staging = path + '.framelab-' + randomUUID() + '.tmp';
  try { writeFileSync(staging, text, {encoding:'utf8', flag:'wx'}); renameSync(staging, path); }
  finally { rmSync(staging, {force:true}); }
}

function cliDisable(cli, configDir, {scope, project}, id) {
  const args = ['plugin','disable',id,'--scope',scope,'--json'];
  const [command, argv] = /\.(?:mjs|cjs|js)$/i.test(cli) ? [process.execPath, [cli, ...args]] : [cli, args];
  const defaultDir = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude'));
  const env = samePath(configDir, defaultDir) ? process.env : {...process.env, CLAUDE_CONFIG_DIR: configDir};
  const result = spawnSync(command, argv, {cwd: project || dirname(configDir), env, encoding:'utf8', windowsHide:true, timeout:60000});
  if (result.error || result.status !== 0) throw new Error('claude plugin disable failed');
}

// Back up each settings file, then disable the plugins in that file's own scope. Prefer Claude Code's CLI and
// accept its result only when nothing but those plugins changed; otherwise restore the file and edit its JSON.
export function disableLegacyPlugins(plugins, configDir, cli) {
  const groups = new Map();
  for (const item of plugins) {
    const group = groups.get(item.path) || {...item, ids:[]};
    group.ids.push(item.id);
    groups.set(item.path, group);
  }
  const results = [];
  for (const group of groups.values()) {
    const {path, ids, original} = group;
    if (readText(path) !== original) throw new Error('Claude settings changed during setup. Retry after reviewing ' + path);
    const existed = existsSync(path);
    const before = readRecord(path);
    const backup = existed ? path + '.before-framelab-' + randomUUID() + '.bak' : undefined;
    if (backup) copyFileSync(path, backup);
    let method;
    if (cli) {
      try {
        for (const id of ids) cliDisable(cli, configDir, group, id);
        const after = readRecord(path);
        if (ids.some(id => after.enabledPlugins?.[id] !== false) || withoutIds(after, ids) !== withoutIds(before, ids))
          throw new Error('unexpected settings change');
        method = 'claude-cli';
      } catch {
        if (existed) replaceFile(path, original); else rmSync(path, {force:true});
      }
    }
    if (!method) {
      replaceFile(path, pretty({...before, enabledPlugins:{...before.enabledPlugins, ...Object.fromEntries(ids.map(id => [id, false]))}}));
      method = 'settings-edit';
    }
    results.push({ids, scope:group.scope, path, method, ...(backup ? {backup} : {})});
  }
  return results;
}

// ---- Bare commands left by the retired native Claude mod: /framelab, /close-framelab and /start-framelab ----
// User-scope copies carry the mod's ownership sidecar, which lists the workspaces that installed them. Project
// copies are recorded in that project's .thorvision/claude-mod-install.json. Removal reuses the mod's own release
// logic (recorded bytes only, no links, one workspace claim at a time) after a backup outside the skills folder.
const OLD_SKILLS = [
  {name:'framelab', claim:'aliasSkill', schema:'thorvision.framelab-alias-skill/1', shared:true, remove:removeAliasSkill},
  {name:'close-framelab', claim:'closeSkill', schema:'thorvision.close-skill/1', shared:true, remove:removeCloseSkill},
  {name:'start-framelab', claim:'startupSkill', shared:false, remove:(record, workspace) => removeStartupSkill(record, workspace)},
];
const SKILL_SIDECAR = '.framelab-managed.json';
const MOD_RECEIPT = 'thorvision.claude-mod-install/1';
export const LEGACY_SKILL_IDS = /^(?:user|project):(?:framelab|close-framelab|start-framelab)$/;
const skillScopes = {user:'user scope', project:'project scope'};
const KEPT_REASON = {modified:'edited since installation', shared:'still used by another FrameLab workspace', link:'its path contains a link',
  busy:'another installer held its lock; rerun to retry', 'path-mismatch':'it is not at the recorded path', unreadable:'it cannot be read',
  'invalid-owner':'its ownership record is invalid'};
const present = path => !!lstatSync(path, {throwIfNoEntry:false});
const linked = (base, parts) => [base, ...parts.map((_, index) => join(base, ...parts.slice(0, index + 1)))]
  .some(path => lstatSync(path, {throwIfNoEntry:false})?.isSymbolicLink());
const textDigest = path => { try { return sha256(readFileSync(path, 'utf8')); } catch { return undefined; } };
const tryRecord = path => { try { return readRecord(path); } catch { return null; } };

function oldSkillCopies(configDir, workspace) {
  const copies = [];
  for (const skill of OLD_SKILLS) {
    const userPath = join(configDir, 'skills', skill.name, 'SKILL.md');
    if (skill.shared && present(userPath)) {
      const sidecar = join(dirname(userPath), SKILL_SIDECAR);
      const copy = {id:'user:' + skill.name, name:skill.name, scope:'user', path:userPath, sidecar};
      if (linked(configDir, ['skills', skill.name, 'SKILL.md']) || linked(configDir, ['skills', skill.name, SKILL_SIDECAR])) copies.push({...copy, reason:KEPT_REASON.link});
      else if (present(sidecar)) {   // without the sidecar it was never recorded as FrameLab's copy
        const owner = tryRecord(sidecar);
        const valid = owner?.schema === skill.schema && /^[0-9a-f]{64}$/.test(String(owner.sha256)) && Array.isArray(owner.workspaces)
          && owner.workspaces.length > 0 && owner.workspaces.every(item => typeof item === 'string' && item);
        if (!valid) copies.push({...copy, reason:KEPT_REASON['invalid-owner']});
        else if (textDigest(userPath) !== owner.sha256) copies.push({...copy, reason:KEPT_REASON.modified});
        else copies.push({...copy, workspaces:owner.workspaces});
      }
    }
    if (!workspace) continue;
    const path = join(workspace, '.claude', 'skills', skill.name, 'SKILL.md');
    if (!present(path)) continue;
    const receipt = tryRecord(join(workspace, '.thorvision', 'claude-mod-install.json'));
    const record = receipt?.schema === MOD_RECEIPT ? receipt[skill.claim] || receipt.retainedClaims?.[skill.claim] : undefined;
    if (!object(record) || record.shared || !samePath(record.path, path)) continue;   // not recorded as this project's copy
    const copy = {id:'project:' + skill.name, name:skill.name, scope:'project', path, project:workspace};
    if (linked(workspace, ['.claude', 'skills', skill.name, 'SKILL.md'])) copies.push({...copy, reason:KEPT_REASON.link});
    else if (textDigest(path) !== record.sha256) copies.push({...copy, reason:KEPT_REASON.modified});
    else copies.push({...copy, record:{path:record.path, sha256:record.sha256, shared:false}});
  }
  return copies;
}

// A copy stays while the old plugin remains enabled where that copy applies, apart from the plugin entries
// this installation disables. A user-scope copy applies to every project that the sidecar records.
function pluginStillUsing(configDir, copy, disabling) {
  const pending = new Set(disabling.map(item => item.path + '\n' + item.id));
  const checks = copy.scope === 'user'
    ? [[undefined, true], ...copy.workspaces.filter(item => isAbsolute(item)).map(item => [resolve(item), false])]
    : [[copy.project, false]];
  for (const [project, all] of checks) {
    let found;
    try { found = findLegacyPlugins(configDir, project, all); }
    catch { return 'the old FrameLab plugin may still be in use in ' + project; }
    const left = found.find(item => !pending.has(item.path + '\n' + item.id));
    if (left) return 'the old FrameLab plugin is still enabled in ' + scopeLabels[left.scope] + (left.project ? ' ' + left.project : '');
  }
  return '';
}

export function reviewLegacySkills(configDir, workspace, disabling = []) {
  const remove = [];
  const kept = [];
  for (const copy of oldSkillCopies(configDir, workspace)) {
    const command = '/' + copy.name;
    const reason = copy.reason || pluginStillUsing(configDir, copy, disabling);
    if (reason) kept.push({id:copy.id, scope:copy.scope, command, path:copy.path, reason,
      label:'Kept old ' + command + ' command (' + skillScopes[copy.scope] + ', ' + reason + '): ' + copy.path});
    else remove.push({...copy, command, label:'Remove old ' + command + ' command (' + skillScopes[copy.scope] + ')'});
  }
  return {remove, kept};
}

export function removeLegacySkills(copies, configDir) {
  const removed = [];
  const kept = [];
  for (const copy of copies) {
    const skill = OLD_SKILLS.find(item => item.name === copy.name);
    const backup = join(copy.scope === 'user' ? configDir : join(copy.project, '.claude'), 'skill-backups',
      copy.name + '-before-framelab-' + randomUUID());
    mkdirSync(backup, {recursive:true});
    copyFileSync(copy.path, join(backup, 'SKILL.md'));
    if (copy.sidecar && present(copy.sidecar)) copyFileSync(copy.sidecar, join(backup, SKILL_SIDECAR));
    let outcome = {removed:false, reason:'absent'};
    if (copy.scope === 'user') {
      // Release each recorded workspace claim; the mod's logic deletes the copy with the last one.
      for (const workspace of copy.workspaces) {
        outcome = skill.remove({path:copy.path, shared:true}, workspace, {scope:'user', configDir});
        if (outcome.removed || outcome.reason !== 'shared') break;
      }
    } else outcome = skill.remove(copy.record, copy.project);
    const entry = {scope:copy.scope, command:copy.command, path:copy.path};
    if (outcome.removed) removed.push({...entry, backup});
    else {
      rmSync(backup, {recursive:true, force:true});
      if (outcome.reason !== 'absent') kept.push({...entry, reason:KEPT_REASON[outcome.reason] || outcome.reason});
    }
  }
  return {removed, kept};
}

export function hostPlan({agent, scope, workspace, home, isolated, configDir, runtime, previous, legacy = {}, disablePlugins = false, claudeCli = null}) {
  const user = scope === 'user';
  const root = configDir || (!isolated && process.env.CLAUDE_CONFIG_DIR);
  const claudeDir = claudeConfigDir(home, isolated, configDir);
  const codexDir = codexConfigDir(home, isolated);
  const legacyClaude = join(claudeDir,'.config.json');
  const globalClaude = existsSync(legacyClaude) ? legacyClaude : root ? join(claudeDir,'.claude.json') : join(home,'.claude.json');
  const statePath = workspace && join(workspace,'.thorvision','workspace.json');
  const stateOriginal = statePath ? readText(statePath) : '';
  const state = statePath ? readRecord(statePath) : {};
  if (state.schema !== undefined && state.schema !== 'thorvision.workspace/1') throw new Error('Unrecognized FrameLab workspace record.');
  const camera = workspace ? process.env.THORVISION_CAMERA || state.camera || '' : '';
  // An address recorded by an earlier installer only reproduces the command that installer wrote.
  const address = url => typeof url === 'string' && url ? [LEGACY_ADDRESS_OPTION,url] : [];
  const command = (rt, url, cam = camera, script = 'thorvision-framelab.mjs') => ({command:process.execPath, args: [join(rt,'bin',script),'serve',
    ...(workspace ? ['--workspace',workspace] : []),...address(url),...(cam ? ['--camera',cam] : [])]});
  const entry = command(runtime);
  const priorEntries = [];
  if (previous.runtime && (!workspace || samePath(previous.workspace,workspace)))
    priorEntries.push(command(previous.runtime, previous.deviceUrl, previous.camera || state.camera || ''));
  for (const saved of [state, ...(Array.isArray(state.runtimeHistory) ? state.runtimeHistory : [])]) {
    if (saved?.schema === 'thorvision.workspace/1' && saved.runtime && samePath(saved.workspace, workspace)) {
      for (const script of ['thorvision-framelab.mjs','thorvision-mcp.mjs']) priorEntries.push(command(saved.runtime,saved.deviceUrl,saved.camera || '',script));
    }
  }
  let legacySkills;
  let legacyPlugins = [];
  let oldClaudeSkills = {remove:[], kept:[]};
  let config;
  let extra;
  let skillRoot;
  if (agent === 'codex') {
    const path = user ? join(codexDir,'config.toml') : join(workspace,'.codex','config.toml');
    const plan = (path, recordedSha256, legacyDigests) => planUserRegistration({path,entry,priorEntries,recordedSha256,legacyDigests});
    config = plan(path, previous.registration?.entrySha256 || state.managedMcp?.codex?.entrySha256, legacy.digests);
    legacySkills = legacy.skills;
    if (scope === 'both') extra = plan(join(codexDir,'config.toml'),previous.codexUser?.entrySha256);
    skillRoot = user ? join(home,'.agents','skills') : join(workspace,'.agents','skills');
    if (!user && existsSync(join(workspace,'.codex','skills','thorvision-framelab','SKILL.md'))) skillRoot = join(workspace,'.codex','skills');
  } else {
    legacyPlugins = findLegacyPlugins(claudeDir,workspace,user).map(item => ({...item, original:readText(item.path)}));
    if (legacyPlugins.length && !disablePlugins) throw stopForPlugins(legacyPlugins);
    oldClaudeSkills = reviewLegacySkills(claudeDir, workspace, legacyPlugins);
    const path = user ? globalClaude : join(workspace,'.mcp.json');
    const original = readText(path);
    const document = readRecord(path);
    if (document.mcpServers !== undefined && !object(document.mcpServers)) throw new Error('Invalid mcpServers in '+path);
    const servers = {...document.mcpServers};
    for (const key of entryKeys) {
      if (!own(servers,key)) continue;
      const hash = entryHash(servers[key]);
      const receipt = previous.registration || state.managedMcp?.claude;
      if (!(key === 'framelab' && hash === entryHash(entry)) && !(receipt?.key === key && receipt.entrySha256 === hash)
        && !priorEntries.some(prior => entryHash(prior) === hash)) {
        throw new Error('The existing '+key+' MCP registration at '+path+' is unmanaged or edited. Review it before retrying.');
      }
      delete servers[key];
    }
    const global = user ? document : readRecord(globalClaude);
    if (!user && own(global.mcpServers || {},'thorvision'))
      throw new Error('A user-level Claude MCP registration named thorvision already exists. Review its scope before retrying.');
    for (const [project, saved] of Object.entries(global.projects || {})) {
      const local = saved?.mcpServers || {};
      if ((user && own(local,'thorvision')) || (!user && samePath(project,workspace) && entryKeys.some(key => own(local,key))))
        throw new Error('A local Claude MCP registration already supplies FrameLab. Review its scope before retrying.');
    }
    const updated = {...document,mcpServers:{...servers,framelab:entry}};
    const text = JSON.stringify(document) === JSON.stringify(updated) ? original : pretty(updated);
    config = {path,original,text,entrySha256:entryHash(entry)};
    skillRoot = join(user ? claudeDir : join(workspace,'.claude'),'skills');
  }
  return {entry,config,extra,skillRoot,legacySkills,legacyPlugins,oldClaudeSkills,claudeDir,claudeCli,state,statePath,stateOriginal,camera};
}

export function applyScope(plan,{agent, workspace, runtime, previous, replace}) {
  const {config,extra,skillRoot,state,statePath,camera} = plan;
  const release = readRecord(join(runtime,'release.json'));
  const skillFiles = {};
  const writes = [];
  for (const [name, expected] of Object.entries(release.files || {})) {
    if (!/^skills\/thorvision-(?:framelab|analytics)\//.test(name)) continue;
    const dest = join(skillRoot,name.slice('skills/'.length));
    for (let path = dest; ; path=dirname(path)) {
      if (lstatSync(path,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Skill path contains a symbolic link: '+path);
      if (path === skillRoot) break;
    }
    const contents = readFileSync(join(runtime,name),'utf8');
    if (sha256(Buffer.from(contents)) !== expected) throw new Error('Installed skill differs from its manifest: '+name);
    const original = readText(dest);
    const hash = sha256(Buffer.from(original));
    if (existsSync(dest) && original !== contents && !replace && previous.skillFiles?.[dest] !== hash && state.managedSkills?.[dest] !== hash && plan.legacySkills?.[dest] !== hash)
      throw new Error('The skill at '+dest+' has unrecorded edits. Review it before using --replace-skill.');
    skillFiles[dest] = expected;
    writes.push({path:dest,original,text:contents});
  }
  const registration = {path:config.path,key:'framelab',entrySha256:config.entrySha256};
  if (statePath) {
    const prior = [state,...(Array.isArray(state.runtimeHistory) ? state.runtimeHistory : [])]
      .filter(record => record?.schema === 'thorvision.workspace/1' && record.runtime && samePath(record.workspace,workspace))
      .map(record => ({schema:record.schema,workspace,runtime:record.runtime,camera:record.camera || ''}))
      .filter(record => !samePath(record.runtime,runtime) || record.camera !== camera);
    const runtimeHistory = [...new Map(prior.map(record => [JSON.stringify(record),record])).values()].slice(0,32);
    const saved = {...withoutAddress(state), schema:'thorvision.workspace/1', workspace,camera,runtime,runtimeVersion:release.version,runtimeHistory,
      releaseFilesSha256:release.filesSha256,managedSkills:{...state.managedSkills,...skillFiles},
      managedMcp:{...state.managedMcp,[agent]:registration}};
    writes.push({path:statePath,original:plan.stateOriginal,text:pretty(saved)});
  }
  for (const change of [config,...(extra ? [extra] : []),...writes]) {
    if (readText(change.path) !== change.original) throw new Error('A FrameLab configuration or skill changed during installation. Retry after reviewing it.');
  }
  for (const change of [...writes,config,...(extra ? [extra] : [])]) writeConfig(change);
  return {skillFiles,registration,...(extra ? {codexUser:{path:extra.path,entrySha256:extra.entrySha256}} : {})};
}
