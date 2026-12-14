import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectEntry } from '../codex/codex-config.mjs';
import { node, readJson, rootBundle, temp, write } from './helpers.mjs';

function fixture(t, agent, scope) {
  const root = temp('framelab-scoped-test-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(project);
  const bundle = rootBundle(join(root, 'package'), 'scoped').root;
  const projectScope = scope === 'project';
  const owner = projectScope ? project : home;
  const skills = join(owner, agent === 'claude' ? '.claude' : '.agents', 'skills');
  const config = agent === 'codex' ? join(owner, '.codex', 'config.toml') : join(owner, projectScope ? '.mcp.json' : '.claude.json');
  const receipt = projectScope ? join(owner,'.thorvision','framelab-distribution.json') : join(owner,'.thorvision','installations',agent+'.json');
  const args = ['--agent',agent,'--scope',scope,'--home',home, ...(projectScope ? ['--workspace',project] : [])];
  const install = (extra = [], env = {}) => node(join(bundle,'install-framelab.mjs'), [...args,'--quiet',...extra],env,project);
  const check = (extra = [], env = {}) => node(join(bundle,'check-install.mjs'), [...args,...extra], env, project);
  return { root,home,project,config,skills,receipt,install,check };
}

for (const agent of ['claude','codex']) for (const scope of ['project','user']) {
  test(agent + ' ' + scope + ' installs one portable registration and skills, repeats without changes and checks offline', t => {
    const ctx = fixture(t,agent,scope);
    const result = ctx.install();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
    const entry = agent === 'codex' ? projectEntry(ctx.config) : readJson(ctx.config).mcpServers.framelab;
    assert.equal(entry.args.includes('--workspace'),scope === 'project');
    assert.equal(entry.args.includes(ctx.project),scope === 'project');
    for (const name of ['thorvision-analytics','thorvision-framelab']) assert.ok(existsSync(join(ctx.skills,name,'SKILL.md')));
    if (scope === 'user') {
      for (const name of ['.mcp.json','.codex','.claude','.agents','.thorvision']) assert.ok(!existsSync(join(ctx.project,name)),name);
    } else {
      assert.ok(!existsSync(join(ctx.home, agent === 'claude' ? '.claude' : '.agents','skills')));
    }
    const saved = readFileSync(ctx.receipt, 'utf8');
    const config = readFileSync(ctx.config,'utf8');
    assert.equal(ctx.install().status,0);
    assert.equal(readFileSync(ctx.receipt,'utf8'),saved);
    assert.equal(readFileSync(ctx.config,'utf8'),config);
    const check = ctx.check();
    assert.equal(check.status,0,check.stderr);
    assert.ok(JSON.parse(check.stdout).ok);
  });
}

test('Claude accepts a historical plugin receipt after removal, and preserves unrelated user configuration', t => {
  const ctx = fixture(t,'claude','project');
  write(ctx.project,{'.thorvision/claude-mod-install.json':'{"legacy":true}\n',
    '.mcp.json':JSON.stringify({editor:'keep',mcpServers:{mesh:{command:'other'}}})});
  assert.equal(ctx.install().status,0);
  const document = readJson(ctx.config);
  assert.equal(document.editor,'keep');
  assert.deepEqual(document.mcpServers.mesh,{command:'other'});
  assert.ok(document.mcpServers.framelab);
  assert.deepEqual(readJson(join(ctx.project,'.thorvision','claude-mod-install.json')),{legacy:true});
});

test('Claude rejects an active native plugin before writing host configuration, then permits installation after removal', t => {
  const ctx = fixture(t,'claude','project');
  const id = 'framelab@thorvision-framelab-project';
  write(ctx.home,{'.claude/plugins/installed_plugins.json':JSON.stringify({version:2,plugins:{[id]:[{scope:'project',projectPath:ctx.project}]}})});
  let result = ctx.install();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/old FrameLab plugin is still enabled/);
  assert.ok(!existsSync(ctx.config));
  write(ctx.home,{'.claude/plugins/installed_plugins.json':JSON.stringify({version:2,plugins:{}})});
  write(ctx.project,{'.claude/settings.local.json':JSON.stringify({enabledPlugins:{[id]:true}})});
  result = ctx.install();
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/old FrameLab plugin is still enabled/);
  assert.ok(!existsSync(ctx.config));
  write(ctx.project,{'.claude/settings.local.json':JSON.stringify({enabledPlugins:{}})});
  result = ctx.install();
  assert.equal(result.status,0,result.stderr);
});

test('Claude preserves an unmanaged registration and a modified portable skill', t => {
  const ctx = fixture(t,'claude','user');
  write(ctx.home,{'.claude.json':JSON.stringify({editor:'keep',mcpServers:{framelab:{command:'operator-edited'}}})});
  const original = readFileSync(ctx.config,'utf8');
  const conflict = ctx.install();
  assert.notEqual(conflict.status,0);
  assert.match(conflict.stderr,/unmanaged or edited/);
  assert.equal(readFileSync(ctx.config,'utf8'),original);
  write(ctx.home,{'.claude.json':JSON.stringify({editor:'keep',mcpServers:{}})});
  const first = ctx.install();
  assert.equal(first.status,0,first.stderr);
  const skill = join(ctx.skills,'thorvision-framelab','SKILL.md');
  writeFileSync(skill,'operator edit');
  const repeat = ctx.install();
  assert.notEqual(repeat.status,0);
  assert.match(repeat.stderr,/unrecorded edits/);
  assert.equal(readFileSync(skill,'utf8'),'operator edit');
});

test('the address option is refused in one sentence before anything is installed', t => {
  const ctx = fixture(t,'claude','project');
  const result = ctx.install(['--device-url','http://127.0.0.1:1/framelab']);
  assert.notEqual(result.status,0);
  assert.equal(result.stderr.trim(),'FrameLab no longer needs a device address: ThorVision Desktop connects to the device.');
  assert.ok(!existsSync(ctx.config) && !existsSync(ctx.receipt));
});

test('--check-desktop reports whether ThorVision Desktop is reachable; offline is the default', t => {
  const ctx = fixture(t,'codex','project');
  assert.equal(ctx.install().status,0);
  assert.equal(readJson(ctx.receipt).checks.desktop,'not-checked');
  let result = ctx.install(['--check-desktop']);
  assert.equal(result.status,0,result.stderr);
  assert.equal(readJson(ctx.receipt).checks.desktop,'reachable');
  // Desktop not running: local setup still passes and the answer is recorded. --check-device is the earlier name.
  result = node(join(ctx.root,'package','install-framelab.mjs'),
    ['--agent','codex','--scope','project','--home',ctx.home,'--workspace',ctx.project,'--check-device'],{FAKE_DESKTOP:'absent'},ctx.project);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/ThorVision Desktop: not reachable \(ThorVision Desktop is not running\./);
  assert.equal(readJson(ctx.receipt).checks.desktop,'not-reachable');
  // The installed check: offline unless asked, then the runtime's own answer.
  const offline = ctx.check();
  assert.equal(offline.status,0,offline.stderr);
  assert.ok(JSON.parse(offline.stdout).args.includes('--offline'));
  const online = ctx.check(['--check-desktop'],{FAKE_DESKTOP:'absent'});
  assert.notEqual(online.status,0);
  assert.match(JSON.parse(online.stdout).error,/ThorVision Desktop is not running/);
});
