// Offline tests: the installer-owned bare /framelab alias of the plugin's sidebar skill.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { aliasText, installAliasSkill, planAliasSkill } from '../claude/startup-skill.mjs';
import { calls, claudeBundle, fakeClaude, fakeRuntime, mutating, node, readJson, rootBundle, sidebarSkill, temp } from './helpers.mjs';

const device = 'http://192.168.1.20:8000/framelab';
const hasBackup = dir => existsSync(dir) && readdirSync(dir).some(name => name.includes('.before-framelab-'));
const expectedAlias = label => sidebarSkill(label).replace(/^name: sidebar$/m, 'name: framelab');

function setup() {
  const root = temp('framelab-alias-');
  const ctx = { root, config: join(root, 'claude-config'), workspace: join(root, 'ws A'), other: join(root, 'ws B'),
    c4: claudeBundle(join(root, 'c4'), 'candidate4'),
    c5: claudeBundle(join(root, 'c5'), 'candidate5', 'current', { sidebar: true }),
    c5b: claudeBundle(join(root, 'c5b'), 'candidate5b', 'current', { sidebar: true }),
    runtime: fakeRuntime(join(root, 'runtime'), 'rt') };
  for (const dir of [ctx.workspace, ctx.other, join(ctx.config, 'skills/personal')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'unrelated user skill');
  return ctx;
}

const mod = (ctx, which, { workspace = ctx.workspace, scope = 'user', env = {} } = {}) =>
  node(join(ctx[which], 'claude/install-claude-mod.mjs'), ['--runtime', ctx.runtime, '--workspace', workspace, '--device-url', device,
    '--claude', fakeClaude, '--scope', scope, '--config-dir', ctx.config], { FAKE_CLAUDE_NORMALIZE: '1', ...env });
const restore = (ctx, which) => node(join(ctx[which], 'claude/install-claude-mod.mjs'),
  ['--restore-previous', '--workspace', ctx.workspace, '--config-dir', ctx.config, '--claude', fakeClaude]);
const userAlias = ctx => join(ctx.config, 'skills/framelab/SKILL.md');
const userClose = ctx => join(ctx.config, 'skills/close-framelab/SKILL.md');
const projectAlias = workspace => join(workspace, '.claude/skills/framelab/SKILL.md');
const receipt = workspace => readJson(join(workspace, '.thorvision/claude-mod-install.json'));
const forgetMod = ctx => {
  const path = join(ctx.config, 'fake-state.json');
  const value = readJson(path);
  for (const key of ['marketplaces', 'plugins']) for (const [name, item] of Object.entries(value[key] || {})) if (/framelab/.test(item.name || item.id)) delete value[key][name];
  writeFileSync(path, JSON.stringify(value));
};

test('a candidate 5 alias rewrites only the legacy sidebar skill name', () => {
  const real = sidebarSkill('candidate 5');
  const alias = aliasText(real);
  assert.match(alias, /^name: framelab$/m);
  assert.doesNotMatch(alias, /^name: sidebar$/m);
  const lines = text => text.split(/\r?\n/);
  assert.equal(lines(alias).length, lines(real).length);
  assert.deepEqual(lines(alias).filter((line, n) => line !== lines(real)[n]), ['name: framelab']);
  const crlf = aliasText('---\r\nname: sidebar\r\n---\r\nbody name: sidebar\r\n');
  assert.equal(crlf, '---\r\nname: framelab\r\n---\r\nbody name: sidebar\r\n');
  assert.throws(() => aliasText('---\nname: other\n---\n'), /named sidebar/);
  assert.throws(() => aliasText('no frontmatter'), /frontmatter/);
});

test('root installer retires explicit native mod installation before changing any settings', () => {
  const root = temp('framelab-retired-mod-');
  const bundle = rootBundle(join(root,'bundle'),'current').root;
  const home = join(root,'home'), workspace = join(root,'workspace');
  const result = node(join(bundle,'install-framelab.mjs'), ['--agent','claude','--claude-mode','mod','--workspace',workspace,'--home',home]);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/native Claude mod is retired/);
  assert.ok(!existsSync(home) && !existsSync(workspace));
});

test('C4-shaped package without the sidebar skill installs no alias and keeps existing guidance', () => {
  const ctx = setup();
  const result = mod(ctx, 'c4');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(join(ctx.config, 'skills/framelab')));
  assert.ok(existsSync(userClose(ctx)));
  assert.equal(receipt(ctx.workspace).aliasSkill, undefined);
  assert.match(receipt(ctx.workspace).next, /\/start-framelab to begin/);
  assert.doesNotMatch(receipt(ctx.workspace).next, /\/framelab:sidebar/);
});

test('upgrade C4 -> C5 keeps the close receipt and adds the alias; C5 -> C5b upgrades it with a backup', () => {
  const ctx = setup();
  assert.equal(mod(ctx, 'c4').status, 0);
  const closeBefore = receipt(ctx.workspace).closeSkill;
  const up = mod(ctx, 'c5');
  assert.equal(up.status, 0, up.stderr);
  assert.equal(readFileSync(userAlias(ctx), 'utf8'), expectedAlias('candidate5'));
  assert.deepEqual(readJson(join(ctx.config, 'skills/framelab/.framelab-managed.json')).workspaces, [ctx.workspace]);
  assert.ok(existsSync(receipt(ctx.workspace).closeSkill.path));
  assert.notEqual(closeBefore.sha256, undefined);
  const next = mod(ctx, 'c5b');
  assert.equal(next.status, 0, next.stderr);
  assert.equal(readFileSync(userAlias(ctx), 'utf8'), expectedAlias('candidate5b'));
  assert.ok(hasBackup(join(ctx.config, 'skills/framelab')));
  assert.equal(readFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'utf8'), 'unrelated user skill');
});

test('separate workspaces share the user alias through its own ownership record', () => {
  const ctx = setup();
  assert.equal(mod(ctx, 'c5').status, 0);
  forgetMod(ctx);
  const b = mod(ctx, 'c5b', { workspace: ctx.other });
  assert.equal(b.status, 0, b.stderr);
  assert.equal(readFileSync(userAlias(ctx), 'utf8'), expectedAlias('candidate5b'));
  forgetMod(ctx);
  assert.equal(mod(ctx, 'c5b').status, 0);
  const owner = readJson(join(ctx.config, 'skills/framelab/.framelab-managed.json'));
  assert.equal(owner.schema, 'thorvision.framelab-alias-skill/1');
  assert.equal(owner.workspaces.length, 2);
});

test('unmanaged /framelab skill, /framelab command or link is refused before any mutation (close included)', () => {
  const cases = {
    skill: ctx => { mkdirSync(join(ctx.config, 'skills/framelab'), { recursive: true }); writeFileSync(userAlias(ctx), 'my own framelab'); },
    command: ctx => { mkdirSync(join(ctx.config, 'commands'), { recursive: true }); writeFileSync(join(ctx.config, 'commands/framelab.md'), 'my command'); },
    link: ctx => { const target = join(ctx.root, 'elsewhere'); mkdirSync(target); symlinkSync(target, join(ctx.config, 'skills/framelab'), 'junction'); },
    owner: ctx => { mkdirSync(join(ctx.config, 'skills/framelab'), { recursive: true }); writeFileSync(join(ctx.config, 'skills/framelab/.framelab-managed.json'), 'garbage'); },
  };
  for (const [kind, prepare] of Object.entries(cases)) {
    const ctx = setup();
    prepare(ctx);
    const refused = mod(ctx, 'c5');
    assert.notEqual(refused.status, 0, kind);
    assert.match(refused.stderr, { skill: /unmanaged or changed \/framelab skill/, command: /\/framelab command already exists/, link: /contains a link/, owner: /ownership record is invalid/ }[kind]);
    assert.deepEqual(mutating(calls(ctx.config)), [], kind);
    assert.ok(!existsSync(userClose(ctx)), `${kind}: close not written`);
    assert.ok(!existsSync(join(ctx.workspace, '.thorvision/claude-mod-install.json')));
    if (kind === 'skill') assert.equal(readFileSync(userAlias(ctx), 'utf8'), 'my own framelab');
    if (kind === 'command') assert.equal(readFileSync(join(ctx.config, 'commands/framelab.md'), 'utf8'), 'my command');
  }
  // A project-scope install ignores a user-scope /framelab skill (different scope), and vice versa.
  const ctx = setup();
  cases.skill(ctx);
  const project = mod(ctx, 'c5', { scope: 'project' });
  assert.equal(project.status, 0, project.stderr);
  assert.equal(readFileSync(userAlias(ctx), 'utf8'), 'my own framelab');
  assert.equal(readFileSync(projectAlias(ctx.workspace), 'utf8'), expectedAlias('candidate5'));
});

test('an edited managed alias blocks an upgrade and is preserved', () => {
  const ctx = setup();
  assert.equal(mod(ctx, 'c5').status, 0);
  writeFileSync(userAlias(ctx), 'edited by the user');
  const refused = mod(ctx, 'c5b');
  assert.match(refused.stderr, /unmanaged or changed \/framelab/);
  assert.equal(readFileSync(userAlias(ctx), 'utf8'), 'edited by the user');
});

test('an interrupted Claude step writes no alias; the rerun completes it', () => {
  const ctx = setup();
  const failed = mod(ctx, 'c5', { env: { FAKE_CLAUDE_FAIL: 'plugin install' } });
  assert.notEqual(failed.status, 0);
  assert.ok(!existsSync(userAlias(ctx)));
  const rerun = mod(ctx, 'c5');
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.equal(receipt(ctx.workspace).aliasSkill.sha256, readJson(join(ctx.config, 'skills/framelab/.framelab-managed.json')).sha256);
});

test('local scope: a write-time change since planning is refused and preserved', () => {
  const ctx = setup();
  const source = join(ctx.c5, 'claude/marketplace/thorvision-framelab/skills/sidebar/SKILL.md');
  const plan = planAliasSkill({ scope: 'local', workspace: ctx.workspace, configDir: ctx.config, source });
  mkdirSync(join(ctx.workspace, '.claude/skills/framelab'), { recursive: true });
  writeFileSync(projectAlias(ctx.workspace), 'user file');
  assert.throws(() => installAliasSkill(plan), /changed since planning/);
  assert.equal(readFileSync(projectAlias(ctx.workspace), 'utf8'), 'user file');
  assert.ok(!existsSync(join(ctx.workspace, '.claude/skills/framelab/.framelab-managed.json')));
});

test('--restore-previous / reinstall of a package without the sidebar releases only an unedited, unshared alias', () => {
  for (const kind of ['clean', 'edited', 'shared']) {
    const ctx = setup();
    assert.equal(mod(ctx, 'c4').status, 0);
    assert.equal(mod(ctx, 'c5').status, 0);
    if (kind === 'edited') writeFileSync(userAlias(ctx), 'edited by the user');
    if (kind === 'shared') {
      const path = join(ctx.config, 'skills/framelab/.framelab-managed.json');
      const value = readJson(path);
      writeFileSync(path, JSON.stringify({ ...value, workspaces: [...value.workspaces, ctx.other] }));
    }
    const restored = restore(ctx, 'c5');
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(existsSync(userAlias(ctx)), kind !== 'clean', kind);
    assert.equal(receipt(ctx.workspace).aliasSkill, undefined);
    assert.equal(receipt(ctx.workspace).aliasSkillKept, kind === 'clean' ? undefined : kind === 'edited' ? 'modified' : 'shared');
    assert.ok(existsSync(userClose(ctx)), 'close kept (C4 ships it)');
    assert.equal(readFileSync(join(ctx.config, 'skills/personal/SKILL.md'), 'utf8'), 'unrelated user skill');
    if (kind !== 'edited') { const again = mod(ctx, 'c5'); assert.equal(again.status, 0, again.stderr); assert.ok(existsSync(userAlias(ctx))); }
  }
});
