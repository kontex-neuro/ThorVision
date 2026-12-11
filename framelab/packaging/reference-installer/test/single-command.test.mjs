import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeBundle, fakeClaude, fakeRuntime, installerRoot, node, readJson, temp, write } from './helpers.mjs';

const canonical = readFileSync(join(installerRoot, 'claude/framelab-skill.md'), 'utf8');
const read = path => readFileSync(path, 'utf8');

function fixture(scope = 'user') {
  const root = temp('framelab-single-command-');
  const workspace = join(root, 'experiment'), config = join(root, 'profile');
  mkdirSync(workspace); mkdirSync(config);
  const current = claudeBundle(join(root, 'current'), 'new', 'current', { singleCommand: true });
  const old = claudeBundle(join(root, 'older'), 'candidate5', 'current', { sidebar: true });
  const runtime = fakeRuntime(join(root, 'runtime'), 'local');
  const skills = scope === 'user' ? join(config, 'skills') : join(workspace, '.claude/skills');
  const local = join(workspace, '.claude/skills');
  const receipt = join(workspace, '.thorvision/claude-mod-install.json');
  const install = (bundle = current, restore = false) => {
    const args = restore ? ['--restore-previous'] : ['--scope', scope, '--device-url', 'http://127.0.0.1:9/framelab', '--runtime', runtime];
    const result = node(join(bundle, 'claude/install-claude-mod.mjs'), [...args, '--workspace', workspace,
      '--config-dir', config, '--claude', fakeClaude], { CLAUDE_CONFIG_DIR: config, FAKE_CLAUDE_NORMALIZE: '1' });
    assert.equal(result.status, 0, result.stderr);
    return readJson(receipt);
  };
  return { root, workspace, current, old, config, local, skills, receipt, install,
    start: join(local, 'start-framelab/SKILL.md'), close: join(skills, 'close-framelab/SKILL.md'), bare: join(skills, 'framelab/SKILL.md') };
}

for (const scope of ['user', 'local']) {
  test(`fresh ${scope} install supplies one discoverable bare command and two agent guides`, () => {
    const f = fixture(scope), result = f.install();
    assert.equal(read(f.bare), canonical);
    assert.equal(read(join(result.marketplace, 'framelab-skill.md')), canonical);
    assert(!existsSync(f.start)); assert(!existsSync(f.close));
    for (const name of ['start', 'sidebar', 'close-framelab']) assert(!existsSync(join(result.installPath, 'skills', name)));
    for (const name of ['digital-io', 'authoring-guide'])
      assert.match(read(join(result.installPath, 'skills', name, 'SKILL.md')), /^user-invocable: false$/m);
    assert.equal(result.aliasSkill.path, f.bare);
  });
}

test('candidate 5 upgrade retires old aliases, repeats byte-for-byte and restores the old skills from the retained marketplace', () => {
  const f = fixture();
  f.install(f.old);
  const before = [f.start, f.close, f.bare].map(read);
  const upgraded = f.install();
  assert(!existsSync(f.start)); assert(!existsSync(f.close));
  assert.equal(read(f.bare), canonical);
  assert.equal(upgraded.startupSkill, undefined);
  assert.equal(upgraded.closeSkill, undefined);
  const receipt = read(f.receipt);
  f.install();
  assert.equal(read(f.receipt), receipt);
  renameSync(f.old, join(f.root, 'old-zip-no-longer-at-its-original-path'));
  f.install(f.current, true);
  assert.deepEqual([f.start, f.close, f.bare].map(read), before);
});

test('edited formerly managed and unowned shortcuts survive and are named consistently on repeat', () => {
  const f = fixture('local');
  f.install(f.old);
  writeFileSync(f.start, 'my changed startup');
  writeFileSync(f.close, 'my changed close');
  const result = f.install();
  assert.equal(result.startupSkillKept, 'modified');
  assert.equal(result.closeSkillKept, 'modified');
  assert.equal(read(f.start), 'my changed startup'); assert.equal(read(f.close), 'my changed close');
  const receipt = read(f.receipt);
  f.install();
  assert.equal(read(f.receipt), receipt);

  const unowned = fixture('local');
  write(unowned.local, { 'start-framelab/SKILL.md': 'personal startup', 'close-framelab/SKILL.md': 'personal close' });
  const fresh = unowned.install();
  assert.equal(fresh.legacyUnowned.startupSkill, unowned.start);
  assert.equal(fresh.legacyUnowned.closeSkill, unowned.close);
  assert.equal(read(unowned.start), 'personal startup'); assert.equal(read(unowned.close), 'personal close');
});

test('a remaining owner keeps its close skill and the upgraded workspace has a stable repeat receipt', () => {
  const f = fixture();
  f.install(f.old);
  const saved = read(f.close);
  const sidecar = join(f.skills, 'close-framelab/.framelab-managed.json');
  const owner = readJson(sidecar);
  const other = join(f.root, 'other-workspace');
  owner.workspaces.push(other); writeFileSync(sidecar, JSON.stringify(owner));
  assert.equal(f.install().closeSkillKept, 'shared');
  assert.deepEqual(readJson(sidecar).workspaces, [other]);
  assert.equal(read(f.close), saved);
  const receipt = read(f.receipt);
  f.install();
  assert.equal(read(f.receipt), receipt);
});
