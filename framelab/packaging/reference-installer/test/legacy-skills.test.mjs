// Removal of the retired native Claude mod's bare commands (/framelab, /close-framelab, /start-framelab)
// during a standalone Claude installation: offered for approval, removed only when approved and unedited.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { node, pretty, readJson, rootBundle, sha256, temp, write } from './helpers.mjs';

const id = 'framelab@thorvision-framelab-2646740e6c36';
const aliasText = '---\nname: framelab\ndescription: Open the FrameLab sidebar.\ndisable-model-invocation: true\n---\n\nOpen the native sidebar.\n';
const closeText = '---\nname: close-framelab\ndisable-model-invocation: true\n---\nClose the native pane.\n';
const startText = '---\nname: start-framelab\ndisable-model-invocation: true\n---\nOpen FrameLab.\n';

function fixture(t, agent, scope) {
  const root = temp('framelab-legacy-skills-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  const oldWorkspace = join(root, 'Documents', 'FrameLab', 'Claude');
  mkdirSync(project, { recursive: true });
  const bundle = rootBundle(join(root, 'package'), 'skills').root;
  const claudeDir = join(home, '.claude');
  const user = scope === 'user';
  const args = ['--agent', agent, '--scope', scope, '--home', home, '--claude', 'none', ...(user ? [] : ['--workspace', project])];
  const run = (...extra) => node(join(bundle, 'install-framelab.mjs'), [...args, '--quiet', '--device-url', 'http://127.0.0.1:1/framelab', ...extra], {}, project);
  const verbose = (...extra) => node(join(bundle, 'install-framelab.mjs'), [...args, '--device-url', 'http://127.0.0.1:1/framelab', ...extra], {}, project);
  const receipt = user ? join(home, '.thorvision', 'installations', agent + '.json') : join(project, '.thorvision', 'framelab-distribution.json');
  const preflight = () => {
    const result = run('--preflight');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const userSkill = name => join(claudeDir, 'skills', name, 'SKILL.md');
  const projectSkill = name => join(project, '.claude', 'skills', name, 'SKILL.md');
  // The old mod's user-scope copy: the skill plus its ownership sidecar naming the workspaces that installed it.
  const sharedCopy = (name, text, schema, workspaces = [oldWorkspace]) => write(claudeDir, {
    [`skills/${name}/SKILL.md`]: text,
    [`skills/${name}/.framelab-managed.json`]: pretty({ schema, sha256: sha256(text), workspaces }),
  });
  const alias = (workspaces) => sharedCopy('framelab', aliasText, 'thorvision.framelab-alias-skill/1', workspaces);
  const pluginOff = () => write(claudeDir, { 'settings.json': pretty({ theme: 'dark', enabledPlugins: { [id]: false } }) });
  return { root, home, project, oldWorkspace, claudeDir, run, verbose, receipt, preflight, userSkill, projectSkill, sharedCopy, alias, pluginOff };
}
const backups = dir => existsSync(dir) ? readdirSync(dir).filter(name => /-before-framelab-/.test(name)) : [];

test('an unedited user-scope /framelab alias is offered while the plugin is already disabled, kept when declined and removed after approval', t => {
  const ctx = fixture(t, 'claude', 'user');
  ctx.pluginOff();
  ctx.alias();
  const sidecar = join(ctx.claudeDir, 'skills', 'framelab', '.framelab-managed.json');
  const sidecarText = readFileSync(sidecar, 'utf8');
  const review = ctx.preflight();
  assert.deepEqual(review.legacyPlugins, []);
  assert.deepEqual(review.legacySkills, [{ id: 'user:framelab', scope: 'user', command: '/framelab', label: 'Remove old /framelab command (user scope)' }]);
  assert.deepEqual(review.keptSkills, []);

  // Declined: the installation completes and leaves the alias exactly as it was.
  const declined = ctx.run();
  assert.equal(declined.status, 0, declined.stderr);
  assert.equal(readFileSync(ctx.userSkill('framelab'), 'utf8'), aliasText);
  assert.equal(readFileSync(sidecar, 'utf8'), sidecarText);
  assert.ok(!readJson(ctx.receipt).legacySkillsRemoved);

  const approved = ctx.run('--remove-legacy-skills', 'user:framelab');
  assert.equal(approved.status, 0, approved.stderr);
  assert.ok(!existsSync(join(ctx.claudeDir, 'skills', 'framelab')), 'the alias folder is gone');
  const [backup] = backups(join(ctx.claudeDir, 'skill-backups'));
  assert.equal(readFileSync(join(ctx.claudeDir, 'skill-backups', backup, 'SKILL.md'), 'utf8'), aliasText);
  assert.equal(readFileSync(join(ctx.claudeDir, 'skill-backups', backup, '.framelab-managed.json'), 'utf8'), sidecarText);
  assert.ok(existsSync(join(ctx.claudeDir, 'skills', 'thorvision-framelab', 'SKILL.md')), 'the new skill stays');
  assert.deepEqual(readJson(ctx.receipt).legacySkillsRemoved.map(({ scope, command }) => ({ scope, command })), [{ scope: 'user', command: '/framelab' }]);

  // Rerun: nothing left to offer, nothing rewritten.
  assert.deepEqual(ctx.preflight().legacySkills, []);
  const saved = readFileSync(ctx.receipt, 'utf8');
  const again = ctx.run('--remove-legacy-skills', 'all');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(ctx.receipt, 'utf8'), saved);
  assert.equal(backups(join(ctx.claudeDir, 'skill-backups')).length, 1);
});

test('an edited copy is kept and reported, even when removal of all old commands is approved', t => {
  const ctx = fixture(t, 'claude', 'user');
  ctx.pluginOff();
  ctx.alias();
  writeFileSync(ctx.userSkill('framelab'), aliasText + '\nMy own note.\n');
  const review = ctx.preflight();
  assert.deepEqual(review.legacySkills, []);
  assert.equal(review.keptSkills.length, 1);
  assert.match(review.keptSkills[0].label, /^Kept old \/framelab command \(user scope, edited since installation\): /);
  const result = ctx.verbose('--remove-legacy-skills', 'all');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Kept old \/framelab command \(user scope, edited since installation\)/);
  assert.equal(readFileSync(ctx.userSkill('framelab'), 'utf8'), aliasText + '\nMy own note.\n');
  assert.deepEqual(readJson(ctx.receipt).legacySkillsKept.map(({ command, reason }) => ({ command, reason })),
    [{ command: '/framelab', reason: 'edited since installation' }]);
  assert.deepEqual(backups(join(ctx.claudeDir, 'skill-backups')), []);
});

test('with the plugin still enabled, nothing is removed unless the plugin is disabled too', t => {
  const ctx = fixture(t, 'claude', 'user');
  write(ctx.claudeDir, { 'settings.json': pretty({ enabledPlugins: { [id]: true } }) });
  ctx.alias();
  const review = ctx.preflight();
  assert.equal(review.legacyPlugins.length, 1);
  assert.deepEqual(review.legacySkills.map(item => item.id), ['user:framelab']);
  // Declining the plugin stops setup before any change, so the alias stays.
  const declined = ctx.run('--remove-legacy-skills', 'user:framelab');
  assert.notEqual(declined.status, 0);
  assert.match(declined.stderr, /Setup stopped without changes/);
  assert.equal(readFileSync(ctx.userSkill('framelab'), 'utf8'), aliasText);
  const approved = ctx.run('--disable-legacy-plugins', '--remove-legacy-skills', 'user:framelab');
  assert.equal(approved.status, 0, approved.stderr);
  assert.equal(readJson(join(ctx.claudeDir, 'settings.json')).enabledPlugins[id], false);
  assert.ok(!existsSync(ctx.userSkill('framelab')));
});

test('a user-scope alias stays while the old plugin remains enabled for another project', t => {
  const ctx = fixture(t, 'claude', 'project');
  const other = join(ctx.root, 'other project');
  ctx.pluginOff();
  ctx.alias();
  // A local-scope plugin install registers the project and enables the plugin in its settings.local.json.
  write(ctx.claudeDir, { 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { [id]: [{ scope: 'local', projectPath: other }] } }) });
  write(other, { '.claude/settings.local.json': pretty({ enabledPlugins: { [id]: true } }) });
  const review = ctx.preflight();
  assert.deepEqual(review.legacyPlugins, [], 'the other project is outside this installation');
  assert.deepEqual(review.legacySkills, []);
  assert.match(review.keptSkills[0].label, /still enabled in local project settings/);
  const result = ctx.run('--remove-legacy-skills', 'all');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(ctx.userSkill('framelab'), 'utf8'), aliasText);
});

test('project scope removes the recorded project commands and every claim on shared user copies, then repeats without changes', t => {
  const ctx = fixture(t, 'claude', 'project');
  ctx.pluginOff();
  // Shared by two workspaces; both claims are released and the copy goes with the last one.
  ctx.alias([ctx.oldWorkspace, ctx.project]);
  ctx.sharedCopy('close-framelab', closeText, 'thorvision.close-skill/1');
  write(ctx.project, {
    '.claude/skills/start-framelab/SKILL.md': startText,
    '.claude/skills/close-framelab/SKILL.md': closeText,
  });
  const modReceipt = pretty({ schema: 'thorvision.claude-mod-install/1', pluginId: id, workspace: ctx.project,
    startupSkill: { path: ctx.projectSkill('start-framelab'), sha256: sha256(startText) },
    retainedClaims: { closeSkill: { path: ctx.projectSkill('close-framelab'), sha256: sha256(closeText), shared: false } } });
  write(ctx.project, { '.thorvision/claude-mod-install.json': modReceipt });
  const review = ctx.preflight();
  assert.deepEqual(review.legacySkills.map(item => item.label), [
    'Remove old /framelab command (user scope)', 'Remove old /close-framelab command (user scope)',
    'Remove old /close-framelab command (project scope)', 'Remove old /start-framelab command (project scope)']);
  const result = ctx.run('--remove-legacy-skills', review.legacySkills.map(item => item.id).join(','));
  assert.equal(result.status, 0, result.stderr);
  for (const path of [ctx.userSkill('framelab'), ctx.userSkill('close-framelab'), ctx.projectSkill('close-framelab'), ctx.projectSkill('start-framelab')])
    assert.ok(!existsSync(path), path);
  assert.equal(backups(join(ctx.claudeDir, 'skill-backups')).length, 2);
  assert.equal(backups(join(ctx.project, '.claude', 'skill-backups')).length, 2);
  assert.equal(readFileSync(join(ctx.project, '.thorvision', 'claude-mod-install.json'), 'utf8'), modReceipt, 'the historical mod receipt is preserved');
  assert.deepEqual(ctx.preflight().legacySkills, []);
  const saved = readFileSync(ctx.receipt, 'utf8');
  assert.equal(ctx.run('--remove-legacy-skills', 'all').status, 0);
  assert.equal(readFileSync(ctx.receipt, 'utf8'), saved);
});

test('copies not recorded as FrameLab installations, and empty profiles, are not offered', t => {
  const ctx = fixture(t, 'claude', 'project');
  assert.deepEqual(ctx.preflight(), { schema: 'thorvision.framelab-preflight/1', agent: 'claude', scope: 'project', legacyPlugins: [], legacySkills: [], keptSkills: [] });
  // A user's own /framelab skill without the ownership sidecar, and a project copy without a mod receipt.
  write(ctx.claudeDir, { 'skills/framelab/SKILL.md': aliasText });
  write(ctx.project, { '.claude/skills/start-framelab/SKILL.md': startText });
  const review = ctx.preflight();
  assert.deepEqual([review.legacySkills, review.keptSkills], [[], []]);
  assert.equal(ctx.run('--remove-legacy-skills', 'all').status, 0);
  assert.ok(existsSync(ctx.userSkill('framelab')) && existsSync(ctx.projectSkill('start-framelab')));
});

for (const scope of ['user', 'project']) {
  test(`Codex ${scope} scope leaves the old Claude commands alone`, t => {
    const ctx = fixture(t, 'codex', scope);
    ctx.pluginOff();
    ctx.alias();
    assert.deepEqual(ctx.preflight().legacySkills, []);
    const refused = ctx.run('--remove-legacy-skills', 'all');
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /applies to --agent claude/);
    const result = ctx.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(ctx.userSkill('framelab'), 'utf8'), aliasText);
  });
}
