import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { blockText, projectEntry } from '../codex/codex-config.mjs';
import { sha256, node, readJson, rootBundle, temp, write, pretty } from './helpers.mjs';

// Earlier releases passed and recorded this address; current installs drop it.
const deviceUrl = 'http://127.0.0.1:1/framelab';
const prefix = '[mcp_servers.other]\ncommand = "operator-tool"\n\n';
const suffix = '\n[profiles.keep]\nmodel = "operator-model"\n';

function priorInstall(t) {
  const root = temp('framelab-managed-upgrade-');
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const workspace = join(root,'research');
  const home = join(root,'home');
  const bundle = rootBundle(join(root,'current'),'updated').root;
  const previous = rootBundle(join(root,'previous'),'older','candidate2').root;
  const options = ['--workspace',workspace,'--device-url',deviceUrl,'--home',home];
  mkdirSync(workspace);
  const first = node(join(previous,'install-framelab.mjs'),['--agent','codex',...options]);
  assert.equal(first.status,0,first.stderr);
  const shared = join(workspace,'.thorvision/framelab-distribution.json');
  const receipt = readJson(shared);
  const userPath = join(home,'.codex/config.toml');
  const projectPath = join(workspace,'.codex/config.toml');
  // Earlier runtimes also wrote the address into the registration and the workspace record.
  const unpinned = projectEntry(projectPath);
  const project = {...unpinned,args:[...unpinned.args.slice(0,4),'--device-url',deviceUrl,...unpinned.args.slice(4)]};
  const pinned = blockText(project);
  writeFileSync(projectPath,readFileSync(projectPath,'utf8').replace(blockText(unpinned),pinned));
  const statePath = join(workspace,'.thorvision/workspace.json');
  writeFileSync(statePath,pretty({...readJson(statePath),deviceUrl}));
  // Historical 'both' releases wrote this block in the user's config, placed its digest
  // in the project receipt, and stored global skill hashes exclusively in workspace.json.
  write(home,{'.codex/config.toml':prefix+pinned+suffix});
  const both = {...receipt,codexScope:'both',codexUser:{path:userPath,entrySha256:sha256(pinned)},skillFiles:{}};
  write(workspace,{'.thorvision/framelab-distribution.json.before-framelab-100.bak':pretty(both),
    '.thorvision/framelab-distribution.json':pretty({...receipt,agent:'claude',claudeMode:'skill'})});
  const run = (agent,scope) => node(join(bundle,'install-framelab.mjs'),['--agent',agent,'--scope',scope,
    '--home',home,...(scope === 'project' ? ['--workspace',workspace] : [])]);
  return {root,workspace,home,bundle,run,shared,pinned,projectPath,userPath,statePath,
    skill:join(home,'.agents/skills/thorvision-framelab/SKILL.md')};
}

test('an old pinned Codex user upgrades from a receipt overwritten by Claude and preserves the project and unrelated MCPs', t => {
  const ctx = priorInstall(t);
  const read = path => readFileSync(path,'utf8');
  const savedProject = read(ctx.projectPath);
  const savedReceipt = read(ctx.shared);
  assert.match(read(ctx.skill),/older/);
  const result = ctx.run('codex','user');
  assert.equal(result.status,0,result.stderr);
  assert.equal(read(ctx.projectPath),savedProject);
  assert.equal(read(ctx.shared),savedReceipt);
  const newEntry = projectEntry(ctx.userPath);
  assert.ok(!newEntry.args.includes('--workspace'));
  assert.ok(!newEntry.args.includes('--device-url'),'the recorded address is dropped');
  assert.equal(readJson(join(ctx.home,'.thorvision/installations/codex.json')).deviceUrl,undefined);
  assert.equal(read(ctx.userPath),prefix+blockText(newEntry)+suffix);
  assert.match(read(ctx.skill),/updated/);
  assert.equal(ctx.run('codex','user').status,0);
  assert.equal(read(ctx.userPath),prefix+blockText(newEntry)+suffix);
});

test('historical ownership leaves modified commands and modified skills intact', t => {
  for (const target of ['registration','skill']) {
    const ctx = priorInstall(t);
    if (target === 'registration') writeFileSync(ctx.userPath,(prefix+ctx.pinned+suffix).replace(deviceUrl,'http://127.0.0.1:2/framelab'));
    else writeFileSync(ctx.skill,'operator edit');
    const before = readFileSync(ctx.userPath,'utf8');
    const result = ctx.run('codex','user');
    assert.notEqual(result.status,0);
    assert.match(result.stderr,target === 'registration' ? /differs from this workspace installation/ : /unrecorded edits/);
    assert.equal(readFileSync(ctx.userPath,'utf8'),before);
    if (target === 'skill') assert.equal(readFileSync(ctx.skill,'utf8'),'operator edit');
    assert.ok(!existsSync(join(ctx.home,'.thorvision/installations/codex.json')));
  }
});

test('project installations keep each host receipt and check the requested host across alternating upgrades', t => {
  const ctx = priorInstall(t);
  for (const host of ['codex','claude','codex']) {
    const result = ctx.run(host,'project');
    assert.equal(result.status,0,result.stderr);
    assert.equal(readJson(join(ctx.workspace,'.thorvision/installations',host+'.json')).agent,host);
    assert.equal(readJson(ctx.shared).agent,host);
  }
  assert.ok(!readFileSync(ctx.projectPath,'utf8').includes(deviceUrl),'the project registration no longer carries the address');
  assert.equal(readJson(ctx.statePath).deviceUrl,undefined,'the workspace record no longer carries the address');
  const receipts = join(ctx.workspace,'.thorvision/installations');
  const claude = readJson(join(receipts,'claude.json'));
  const codex = readJson(join(receipts,'codex.json'));
  assert.notEqual(claude.registration.path,codex.registration.path);
  // The legacy shared receipt was last written by Codex. Asking for Claude
  // must use the independent Claude receipt and leave the last-host file alone.
  const check = node(join(ctx.bundle,'check-install.mjs'),['--agent','claude','--workspace',ctx.workspace,'--home',ctx.home]);
  assert.equal(check.status,0,check.stderr);
  assert.equal(readJson(ctx.shared).agent,'codex');
  const other = node(join(ctx.bundle,'check-install.mjs'),['--agent','gemini','--workspace',ctx.workspace,'--home',ctx.home]);
  assert.notEqual(other.status,0);
  assert.match(other.stderr,/No completed installation receipt/);
});
