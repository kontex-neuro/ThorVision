// Offline tests: the bare /close-framelab skill through the root installer and the Claude mod installer.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { calls, claudeBundle, fakeClaude, fakeRuntime, mutating, node, readJson, rootBundle, temp } from './helpers.mjs';

// Only the frozen candidate 2 adapter still takes an address.
const legacyAddress = which => which === 'c2' ? ['--device-url', 'http://192.168.1.20:8000/framelab'] : [];
const hasBackup = dir => readdirSync(dir).some(name => name.includes('.before-framelab-'));

function setup() {
  const root = temp('framelab-close-');
  const ctx = { root, home: join(root, 'home'), config: join(root, 'claude-config'), workspace: join(root, 'ws A'), other: join(root, 'ws B'),
    c3: claudeBundle(join(root, 'c3'), 'candidate3'), c3b: claudeBundle(join(root, 'c3b'), 'candidate3b'),
    c2: claudeBundle(join(root, 'c2'), 'candidate2', 'candidate2'), runtime: fakeRuntime(join(root, 'runtime'), 'rt') };
  mkdirSync(ctx.workspace, { recursive: true });
  mkdirSync(ctx.other, { recursive: true });
  mkdirSync(join(ctx.config, 'skills/personal'), { recursive: true });
  writeFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'unrelated user skill');
  return ctx;
}

const mod = (ctx, which, { workspace = ctx.workspace, scope = 'user', extra = ['--config-dir', ctx.config], env = {} } = {}) =>
  node(join(ctx[which], 'claude/install-claude-mod.mjs'), ['--runtime', ctx.runtime, '--workspace', workspace, ...legacyAddress(which),
    '--claude', fakeClaude, '--scope', scope, ...extra], { FAKE_CLAUDE_NORMALIZE: '1', ...env });
const restore = (ctx, which, workspace = ctx.workspace) => node(join(ctx[which], 'claude/install-claude-mod.mjs'),
  ['--restore-previous', '--workspace', workspace, '--config-dir', ctx.config, '--claude', fakeClaude]);
const userSkill = ctx => join(ctx.config, 'skills/close-framelab/SKILL.md');
const projectSkill = (ctx, workspace = ctx.workspace) => join(workspace, '.claude/skills/close-framelab/SKILL.md');
// Claude no longer lists workspace A's plugin (for example it was uninstalled), as when moving to workspace B.
const forgetMod = ctx => {
  const path = join(ctx.config, 'fake-state.json');
  const value = readJson(path);
  for (const key of ['marketplaces', 'plugins']) for (const [name, item] of Object.entries(value[key] || {})) if (/framelab/.test(item.name || item.id)) delete value[key][name];
  writeFileSync(path, JSON.stringify(value));
};
const claim = (ctx, workspace) => {
  const path = join(ctx.config, 'skills/close-framelab/.framelab-managed.json');
  const value = readJson(path);
  writeFileSync(path, JSON.stringify({ ...value, workspaces: [...value.workspaces, workspace] }));
};
const receipt = (workspace) => readJson(join(workspace, '.thorvision/claude-mod-install.json'));

test('root installer installs portable project skills and leaves old bare native commands out', () => {
  const root = temp('framelab-standalone-');
  const home = join(root,'home'), workspace = join(root,'workspace');
  const bundle = rootBundle(join(root,'bundle'),'current').root;
  const result = node(join(bundle,'install-framelab.mjs'),['--agent','claude','--workspace',workspace,'--home',home]);
  assert.equal(result.status,0,result.stderr);
  assert.ok(existsSync(join(workspace,'.claude/skills/thorvision-framelab/SKILL.md')));
  assert.ok(!existsSync(join(workspace,'.claude/skills/close-framelab/SKILL.md')));
  assert.ok(!existsSync(join(home,'.claude/skills')));
});

test('CLAUDE_CONFIG_DIR selects the user skill location; a project install leaves the config directory alone', () => {
  const ctx = setup();
  const first = mod(ctx, 'c3', { extra: [], env: { CLAUDE_CONFIG_DIR: ctx.config, USERPROFILE: ctx.home, HOME: ctx.home } });
  assert.equal(first.status, 0, first.stderr);
  assert.ok(existsSync(userSkill(ctx)));
  assert.ok(!existsSync(ctx.home));
  forgetMod(ctx);
  assert.equal(readFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'utf8'), 'unrelated user skill');
  const project = mod(ctx, 'c3', { workspace: ctx.other, scope: 'project' });
  assert.equal(project.status, 0, project.stderr);
  assert.ok(existsSync(projectSkill(ctx, ctx.other)));
  assert.ok(!existsSync(join(ctx.other, '.claude/skills/close-framelab/.framelab-managed.json')));
});

test('separate workspaces share one user skill: ownership is recovered from the config directory', () => {
  const ctx = setup();
  assert.equal(mod(ctx, 'c3').status, 0);
  forgetMod(ctx);
  // Workspace B has no receipt, yet the unedited FrameLab copy is recognised and upgraded with a backup.
  const upgraded = mod(ctx, 'c3b', { workspace: ctx.other });
  assert.equal(upgraded.status, 0, upgraded.stderr);
  assert.match(readFileSync(userSkill(ctx), 'utf8'), /candidate3b/);
  assert.ok(hasBackup(join(ctx.config, 'skills/close-framelab')));
  // Workspace A (whose receipt records the older bytes) later reinstalls without a conflict.
  forgetMod(ctx);
  const followed = mod(ctx, 'c3b');
  assert.equal(followed.status, 0, followed.stderr);
  assert.equal(readJson(join(ctx.config, 'skills/close-framelab/.framelab-managed.json')).workspaces.length, 2);
});

test('edited, unmanaged and linked close skills are refused before Claude state changes', () => {
  const ctx = setup();
  mkdirSync(join(ctx.config, 'skills/close-framelab'), { recursive: true });
  writeFileSync(userSkill(ctx), 'my own close');
  const refused = mod(ctx, 'c3');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /unmanaged or changed \/close-framelab/);
  assert.equal(readFileSync(userSkill(ctx), 'utf8'), 'my own close');
  assert.deepEqual(mutating(calls(ctx.config)), []);
  assert.ok(!existsSync(join(ctx.workspace, '.thorvision/claude-mod-install.json')));

  const edited = setup();
  assert.equal(mod(edited, 'c3').status, 0);
  writeFileSync(userSkill(edited), 'edited by the user');
  forgetMod(edited);
  assert.match(mod(edited, 'c3b', { workspace: edited.other }).stderr, /unmanaged or changed/);
  assert.equal(readFileSync(userSkill(edited), 'utf8'), 'edited by the user');

  const linked = setup();
  const target = join(linked.root, 'elsewhere');
  mkdirSync(target);
  symlinkSync(target, join(linked.config, 'skills/close-framelab'), 'junction');
  assert.match(mod(linked, 'c3').stderr, /contains a link/);
  assert.deepEqual(readdirSync(target), []);
});

test('a failed Claude step leaves no skill, and the rerun completes it', () => {
  const ctx = setup();
  const failed = mod(ctx, 'c3', { env: { FAKE_CLAUDE_FAIL: 'plugin install' } });
  assert.notEqual(failed.status, 0);
  assert.ok(!existsSync(userSkill(ctx)) && !existsSync(join(ctx.workspace, '.thorvision/claude-mod-install.json')));
  assert.equal(mod(ctx, 'c3').status, 0);
  assert.equal(receipt(ctx.workspace).closeSkill.sha256, readJson(join(ctx.config, 'skills/close-framelab/.framelab-managed.json')).sha256);
});

test('--restore-previous to a package without the close skill removes only an unedited, unshared copy', () => {
  for (const kind of ['clean', 'edited', 'shared']) {
    const ctx = setup();
    { const old = mod(ctx, 'c2', { env: { FAKE_CLAUDE_VERSION: '2.1.312', FAKE_CLAUDE_NORMALIZE: '0' } }); assert.equal(old.status, 0, old.stderr); }
    assert.ok(!existsSync(userSkill(ctx)), 'older package ships no close skill');
    assert.equal(mod(ctx, 'c3').status, 0);
    assert.ok(existsSync(userSkill(ctx)));
    if (kind === 'edited') writeFileSync(userSkill(ctx), 'edited by the user');
    if (kind === 'shared') claim(ctx, ctx.other);
    const restored = restore(ctx, 'c3');
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(existsSync(userSkill(ctx)), kind !== 'clean');
    assert.equal(receipt(ctx.workspace).closeSkill, undefined);
    assert.equal(receipt(ctx.workspace).closeSkillKept, kind === 'clean' ? undefined : kind === 'edited' ? 'modified' : 'shared');
    assert.equal(readFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'utf8'), 'unrelated user skill');
    if (kind === 'clean') assert.ok(!existsSync(join(ctx.config, 'skills/close-framelab')));
    if (kind !== 'edited') { assert.equal(mod(ctx, 'c3').status, 0); assert.ok(existsSync(userSkill(ctx))); }
  }
});
