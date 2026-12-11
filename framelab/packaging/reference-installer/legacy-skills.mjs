import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const hash = text => createHash('sha256').update(text).digest('hex');

export function planStartupSkill(workspace, source, previous) {
  const root = resolve(workspace);
  let path = root;
  for (const part of ['.claude', 'skills', 'start-framelab', 'SKILL.md']) {
    path = join(path, part);
    if (existsSync(path) && lstatSync(path).isSymbolicLink())
      throw new Error('The /start-framelab skill path contains a link; review it before installation.');
  }
  const text = readFileSync(source, 'utf8');
  if (!/^name: start-framelab\s*$/m.test(text)) throw new Error('The packaged startup skill must be named start-framelab.');
  const sha256 = hash(text);
  const current = existsSync(path) ? hash(readFileSync(path, 'utf8')) : undefined;
  if (current && current !== sha256 && (previous?.path !== path || previous?.sha256 !== current))
    throw new Error('An unmanaged or changed /start-framelab skill exists. Preserve it and review the conflict before installation.');
  return { path, text, sha256, changed: current !== sha256 };
}

export function installStartupSkill(plan) {
  if (plan.changed) {
    mkdirSync(dirname(plan.path), { recursive: true });
    if (existsSync(plan.path)) copyFileSync(plan.path, `${plan.path}.before-framelab-${Date.now()}-${process.hrtime.bigint()}.bak`);
    writeFileSync(plan.path, plan.text, 'utf8');
  }
  return { path: plan.path, sha256: plan.sha256 };
}

// Retire the project-local /start-framelab skill recorded by an earlier package. Only the
// exact recorded path is touched, and only while it still has the recorded bytes.
export function removeStartupSkill(recorded, workspace) {
  if (!recorded?.path || typeof recorded.path !== 'string') return { removed: false, reason: 'absent' };
  const folder = join(resolve(workspace), '.claude', 'skills', 'start-framelab');
  const path = join(folder, 'SKILL.md');
  const key = value => (process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value));
  if (key(recorded.path) !== key(path)) return { removed: false, reason: 'path-mismatch' };
  let at = resolve(workspace);
  if (isLink(at)) return { removed: false, reason: 'link' };
  for (const part of ['.claude', 'skills', 'start-framelab', 'SKILL.md']) {
    at = join(at, part);
    if (isLink(at)) return { removed: false, reason: 'link' };
  }
  if (!isPresent(path)) return { removed: false, reason: 'absent' };
  if (!/^[0-9a-f]{64}$/.test(String(recorded.sha256)) || fileDigest(path) !== recorded.sha256) return { removed: false, reason: 'modified' };
  unlinkSync(path);
  try { rmdirSync(folder); } catch {}
  return { removed: true };
}

// ---- Bare scope-installed skills: /close-framelab and the /framelab alias ----
// User scope installs into the selected Claude config directory, which several workspaces
// can share, so a sidecar records the unedited bytes and the workspaces that rely on them.
// Local and project scopes install into the workspace and never write or delete a sidecar.
// Both skills use the same machinery, each in its own folder with its own sidecar and lock.
const SIDECAR = '.framelab-managed.json';
const LOCK = '.framelab-managed.lock';
const sameKey = path => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

// lstat-based, so dangling links (which existsSync reports as absent) are seen too.
const isPresent = path => { try { lstatSync(path); return true; } catch { return false; } };
const isLink = path => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };
const fileDigest = path => { try { return isPresent(path) ? hash(readFileSync(path, 'utf8')) : undefined; } catch { return undefined; } };

function writeAtomic(path, text) {
  const temp = `${path}.${process.pid}.${process.hrtime.bigint()}.tmp`;
  try { writeFileSync(temp, text, 'utf8'); renameSync(temp, path); } catch (error) { try { unlinkSync(temp); } catch {} throw error; }
}

function bareSkill({ name, schema }) {
  const LINK_ERROR = `The /${name} skill path contains a link; review it before installation.`;
  const INVALID_OWNER = `The /${name} ownership record is invalid. Preserve it and review the conflict before installation.`;

  function location(scope, workspace, configDir) {
    const shared = scope === 'user';
    if (shared && !configDir) throw new Error('The Claude configuration directory is required for user scope.');
    const base = shared ? resolve(configDir) : resolve(workspace);
    const parts = shared ? ['skills', name] : ['.claude', 'skills', name];
    let folder = base;
    if (isLink(folder)) throw new Error(LINK_ERROR);
    for (const part of parts) {
      folder = join(folder, part);
      if (isLink(folder)) throw new Error(LINK_ERROR);
    }
    const path = join(folder, 'SKILL.md'), sidecar = join(folder, SIDECAR);
    for (const item of [path, sidecar, join(folder, LOCK)]) if (isLink(item)) throw new Error(LINK_ERROR);
    // A legacy command file with the same name in the same scope would compete for /<name>.
    const command = join(base, ...(shared ? [] : ['.claude']), 'commands', `${name}.md`);
    return { shared, folder, path, sidecar, command };
  }

  const wellFormed = value => value && typeof value === 'object' && value.schema === schema
    && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.sha256)
    && Array.isArray(value.workspaces) && value.workspaces.length > 0
    && value.workspaces.every(item => typeof item === 'string' && item);

  // undefined: none (or not shared). Object: valid owner data. null: present but invalid.
  function readSidecar(where) {
    if (!where.shared || !isPresent(where.sidecar)) return undefined;
    try { const value = JSON.parse(readFileSync(where.sidecar, 'utf8')); return wellFormed(value) ? value : null; } catch { return null; }
  }

  // Bounded exclusive lock (mkdir is atomic); a lock older than 30 s is treated as abandoned.
  function withLock(folder, action) {
    const lock = join(folder, LOCK);
    let held = false;
    for (let attempt = 0; attempt < 100 && !held; attempt += 1) {
      try { mkdirSync(lock); held = true; } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        try { if (Date.now() - statSync(lock).mtimeMs > 30000) rmdirSync(lock); } catch {}
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    if (!held) throw new Error(`The /${name} skill is being updated by another installer; try again.`);
    try { return action(); } finally { try { rmdirSync(lock); } catch {} }
  }

  // TEXT is the exact bytes to install (already checked/rewritten by the caller).
  function plan({ scope, workspace, configDir, text, previous, checkCommand = false }) {
    const where = location(scope, workspace, configDir);
    if (checkCommand && isPresent(where.command))
      throw new Error(`A /${name} command already exists at ${where.command}. Preserve it and review the conflict before installation.`);
    const sha256 = hash(text);
    const current = fileDigest(where.path);
    const sidecar = readSidecar(where);
    if (sidecar === null) throw new Error(INVALID_OWNER);
    const owned = current && ((previous?.path && sameKey(previous.path) === sameKey(where.path) && previous.sha256 === current)
      || sidecar?.sha256 === current);
    if (current && current !== sha256 && !owned)
      throw new Error(`An unmanaged or changed /${name} skill exists. Preserve it and review the conflict before installation.`);
    return { ...where, text, sha256, workspace: resolve(workspace), changed: current !== sha256, expected: current, scope, configDir, checkCommand };
  }

  function install(planned) {
    const apply = () => {
      // Recheck at write time: the plan may be stale.
      const where = location(planned.scope || (planned.shared ? 'user' : 'local'), planned.workspace, planned.configDir || (planned.shared ? dirname(dirname(planned.folder)) : undefined));
      if (sameKey(where.path) !== sameKey(planned.path)) throw new Error(`The /${name} skill path changed since planning.`);
      if (planned.checkCommand && isPresent(where.command))
        throw new Error(`A /${name} command appeared at ${where.command} since planning. Preserve it and review the conflict.`);
      const current = fileDigest(planned.path);
      if (current !== planned.expected && current !== planned.sha256) throw new Error(`The /${name} skill changed since planning. Preserve it and review the conflict.`);
      const prior = readSidecar(planned);
      if (prior === null) throw new Error(INVALID_OWNER);
      if (current !== planned.sha256) {
        if (current) copyFileSync(planned.path, `${planned.path}.before-framelab-${Date.now()}-${process.hrtime.bigint()}.bak`);
        writeAtomic(planned.path, planned.text);
      }
      if (planned.shared) {
        const workspaces = [...new Set([...(prior?.workspaces || []), planned.workspace])];
        const text = JSON.stringify({ schema, sha256: planned.sha256, workspaces }, null, 2) + '\n';
        if (!isPresent(planned.sidecar) || readFileSync(planned.sidecar, 'utf8') !== text) writeAtomic(planned.sidecar, text);
      }
    };
    if (planned.changed || planned.shared) {
      mkdirSync(planned.folder, { recursive: true });
      if (planned.shared) withLock(planned.folder, apply); else apply();
    }
    return { path: planned.path, sha256: planned.sha256, shared: planned.shared };
  }

  // Decide, without mutating, whether this workspace's claim can be released.
  function judgeRemoval(recorded, workspace, { scope, configDir } = {}) {
    if (!recorded?.path || typeof recorded.path !== 'string') return { reason: 'absent' };
    const shared = Boolean(recorded.shared);
    let where;
    try { where = location(scope || (shared ? 'user' : 'local'), workspace, configDir); } catch (error) {
      return { reason: /link/.test(error.message) ? 'link' : 'unverified' };
    }
    if (where.shared !== shared || sameKey(recorded.path) !== sameKey(where.path)) return { reason: 'path-mismatch' };
    if (!isPresent(where.path)) return { reason: 'absent' };
    const current = fileDigest(where.path);
    if (!current) return { reason: 'unreadable' };
    if (!shared) {
      if (!/^[0-9a-f]{64}$/.test(String(recorded.sha256)) || current !== recorded.sha256) return { reason: 'modified' };
      return { location: where, current, others: [] };
    }
    const owner = readSidecar(where);
    if (!owner || !owner.workspaces.some(item => sameKey(item) === sameKey(workspace))) return { reason: 'invalid-owner' };
    if (current !== owner.sha256) return { reason: 'modified' };
    return { location: where, current, owner, others: owner.workspaces.filter(item => sameKey(item) !== sameKey(workspace)) };
  }

  // Release this workspace's claim (older package without the skill). Only the exact managed
  // path is touched, and only when it is unedited and no other workspace still relies on it.
  function remove(recorded, workspace, options = {}) {
    const verdict = judgeRemoval(recorded, workspace, options);
    if (!verdict.location) return { removed: false, reason: verdict.reason };
    const where = verdict.location;
    if (!where.shared) {
      if (isLink(where.path) || fileDigest(where.path) !== verdict.current) return { removed: false, reason: 'modified' };
      unlinkSync(where.path);
      try { rmdirSync(where.folder); } catch {}
      return { removed: true };
    }
    let outcome;
    try {
      outcome = withLock(where.folder, () => {
        const again = judgeRemoval(recorded, workspace, options);   // recheck under the lock
        if (!again.location) return { removed: false, reason: again.reason };
        if (again.others.length) {
          writeAtomic(where.sidecar, JSON.stringify({ ...again.owner, workspaces: again.others }, null, 2) + '\n');
          return { removed: false, reason: 'shared' };
        }
        unlinkSync(where.path);
        try { unlinkSync(where.sidecar); } catch {}
        return { removed: true };
      });
    } catch { return { removed: false, reason: 'busy' }; }
    if (outcome.removed) try { rmdirSync(where.folder); } catch {}
    return outcome;
  }

  return { location, plan, install, remove };
}

// ---- /close-framelab (unchanged contract) ----
const close = bareSkill({ name: 'close-framelab', schema: 'thorvision.close-skill/1' });

export function closeLocation(scope, workspace, configDir) {
  const { shared, folder, path, sidecar } = close.location(scope, workspace, configDir);
  return { shared, folder, path, sidecar };
}

export function planCloseSkill({ scope, workspace, configDir, source, previous }) {
  close.location(scope, workspace, configDir);   // link checks precede reading the source
  const text = readFileSync(source, 'utf8');
  if (!/^name: close-framelab\s*$/m.test(text)) throw new Error('The packaged close skill must be named close-framelab.');
  const { command, checkCommand, ...plan } = close.plan({ scope, workspace, configDir, text, previous });
  return plan;
}

export const installCloseSkill = plan => close.install(plan);
export const removeCloseSkill = (recorded, workspace, options = {}) => close.remove(recorded, workspace, options);

// ---- Bare /framelab alias of the plugin's /framelab:sidebar skill ----
// The installed bytes are the packaged skills/sidebar/SKILL.md with only its frontmatter
// `name: sidebar` rewritten to `name: framelab`, so the two never drift apart.
const alias = bareSkill({ name: 'framelab', schema: 'thorvision.framelab-alias-skill/1' });
export const ALIAS_SOURCE = 'skills/sidebar/SKILL.md';

export function aliasText(sidebarText) {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(sidebarText);
  if (!match) throw new Error('The packaged sidebar skill has no frontmatter.');
  const names = match[2].split(/\r?\n/).filter(line => /^name\s*:/.test(line));
  if (names.length !== 1 || !/^name: sidebar\s*$/.test(names[0])) throw new Error('The packaged sidebar skill must be named sidebar.');
  const front = match[2].replace(/^name: sidebar(\s*)$/m, 'name: framelab$1');
  return match[1] + front + match[3] + sidebarText.slice(match[0].length);
}

export function aliasLocation(scope, workspace, configDir) {
  const { shared, folder, path, sidecar } = alias.location(scope, workspace, configDir);
  return { shared, folder, path, sidecar };
}

// Packages without plugin entry skills ship the bare /framelab fallback beside
// .claude-plugin at the marketplace root, outside plugin discovery. It is installed verbatim.
export const ROOT_SKILL = 'framelab-skill.md';

export function framelabSkillText(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error('The packaged /framelab skill has no frontmatter.');
  const lines = match[1].split(/\r?\n/);
  const names = lines.filter(line => /^name\s*:/.test(line));
  if (names.length !== 1 || !/^name: framelab\s*$/.test(names[0])) throw new Error('The packaged /framelab skill must be named framelab.');
  if (!lines.some(line => /^disable-model-invocation: true\s*$/.test(line)))
    throw new Error('The packaged /framelab skill must set disable-model-invocation: true.');
  return text;
}

export function planAliasSkill({ scope, workspace, configDir, source, previous }) {
  alias.location(scope, workspace, configDir);
  const raw = readFileSync(source, 'utf8');
  const text = basename(source) === ROOT_SKILL ? framelabSkillText(raw) : aliasText(raw);
  return alias.plan({ scope, workspace, configDir, text, previous, checkCommand: true });
}

export const installAliasSkill = plan => alias.install(plan);
export const removeAliasSkill = (recorded, workspace, options = {}) => alias.remove(recorded, workspace, options);
