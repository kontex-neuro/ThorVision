// Offline tests: candidate 2 -> candidate 3 Claude mod upgrade, repeat, fresh, refusal and recovery.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { calls, claudeBundle, fakeClaude, fakeRuntime, marketplaceFiles, mutating, node, pretty, readJson, sha256, temp, treeBytes, write } from './helpers.mjs';

// The address that candidate 2 and the legacy-named plugin recorded; current installs take none.
const device = 'http://192.168.1.20:8000/framelab';

function setup({ scope = 'user' } = {}) {
  const root = temp('framelab-claude-');
  const workspace = join(root, 'Claude workspace');
  mkdirSync(workspace, { recursive: true });
  const config = join(root, 'claude-config');
  // Unrelated Claude state that must survive every operation.
  mkdirSync(config, { recursive: true });
  const other = join(root, 'other-marketplace');
  mkdirSync(join(other, '.claude-plugin'), { recursive: true });
  writeFileSync(join(other, '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'unrelated', plugins: [] }));
  writeFileSync(join(config, 'fake-state.json'), JSON.stringify({
    marketplaces: { 'unrelated|user|': { name: 'unrelated', path: other, scope: 'user' } },
    plugins: { 'helper@unrelated|user|': { id: 'helper@unrelated', version: '9.0.0', scope: 'user', enabled: true, installPath: join(config, 'helper') } },
    configs: { 'helper@unrelated': { token_name: 'keep-me' } } }, null, 2));
  return {
    root, workspace, config, scope,
    c2: { bundle: claudeBundle(join(root, 'candidate2'), 'candidate2', 'candidate2'), runtime: fakeRuntime(join(root, 'runtime-c2'), 'c2') },
    c3: { bundle: claudeBundle(join(root, 'candidate3'), 'candidate3'), runtime: fakeRuntime(join(root, 'runtime-c3'), 'c3') },
  };
}

function install(ctx, which, { extra = [], env = {}, scope = ctx.scope } = {}) {
  const target = ctx[which];
  const legacy = which === 'c2';
  return node(join(target.bundle, 'claude/install-claude-mod.mjs'), ['--runtime', target.runtime, '--workspace', ctx.workspace,
    ...(legacy ? ['--device-url', device] : []), '--config-dir', ctx.config, '--claude', fakeClaude, ...(scope ? ['--scope', scope] : []), ...extra],
  { FAKE_CLAUDE_VERSION: legacy ? '2.1.312' : '2.1.332', FAKE_CLAUDE_NORMALIZE: legacy ? '0' : '1', ...env });
}

const state = ctx => readJson(join(ctx.config, 'fake-state.json'));
const ours = ctx => Object.values(state(ctx).plugins).find(item => item.id.startsWith('framelab@'));
const receipt = ctx => readJson(join(ctx.workspace, '.thorvision/claude-mod-install.json'));
const hook = ctx => readFileSync(join(ours(ctx).installPath, 'hooks/register.js'), 'utf8');
const unrelatedKept = ctx => {
  const value = state(ctx);
  assert.equal(value.marketplaces['unrelated|user|']?.name, 'unrelated');
  assert.equal(value.plugins['helper@unrelated|user|']?.version, '9.0.0');
  assert.deepEqual(value.configs['helper@unrelated'], { token_name: 'keep-me' });
};

test('candidate 2 user-scope mod upgrades in place to candidate 3 with verified cached bytes', () => {
  const ctx = setup();
  const before = install(ctx, 'c2');
  assert.equal(before.status, 0, before.stderr);
  const old = receipt(ctx);
  assert.match(hook(ctx), /candidate2/);
  const marker = calls(ctx.config).length;

  // No --scope: the recorded user scope is reused (the root installer also forwards it).
  const after = install(ctx, 'c3', { scope: undefined });
  assert.equal(after.status, 0, after.stderr);
  const current = receipt(ctx);
  assert.equal(current.pluginId, old.pluginId, 'stable plugin identity');
  assert.equal(current.scope, 'user');
  assert.notEqual(current.marketplace, old.marketplace);
  assert.match(hook(ctx), /candidate3/, 'installPath holds candidate 3 hook bytes');
  assert.deepEqual(treeBytes(ours(ctx).installPath), treeBytes(join(current.marketplace, 'thorvision-framelab')));
  assert.equal(state(ctx).configs[current.pluginId].bridge_dir, ctx.c3.runtime.replace(/\\/g, '/'));
  assert.equal(ours(ctx).enabled, true);
  const steps = mutating(calls(ctx.config).slice(marker)).map(args => args.slice(0, 3).join(' '));
  assert.deepEqual(steps, ['plugin marketplace add', 'plugin uninstall ' + old.pluginId, 'plugin install ' + old.pluginId]);
  assert.ok(!calls(ctx.config).some(args => args[2] === 'remove'), 'marketplace remove is never used');
  assert.ok(existsSync(old.marketplace), 'previous marketplace is retained for recovery');
  assert.equal(current.previous.marketplace, old.marketplace);
  assert.equal(current.previous.inputs.bridge_dir, ctx.c2.runtime);
  // The address candidate 2 recorded is dropped from the new receipt and its recovery record.
  assert.equal(old.deviceUrl, device);
  assert.ok(!JSON.stringify(current).includes(device), 'no address is stored');
  assert.equal(state(ctx).configs[current.pluginId].device_url, undefined, 'no address option is supplied');
  assert.ok(!existsSync(join(ctx.workspace, '.thorvision/claude-mod-transition.json')));
  assert.match(readFileSync(current.startupSkill.path, 'utf8'), /candidate3/);
  unrelatedKept(ctx);

  // A repeated normal install changes nothing, including the receipt bytes.
  const receiptPath = join(ctx.workspace, '.thorvision/claude-mod-install.json');
  const receiptBytes = readFileSync(receiptPath, 'utf8');
  const stateFiles = () => readdirSync(join(ctx.workspace, '.thorvision')).sort();
  const filesBefore = stateFiles();
  const mark2 = calls(ctx.config).length;
  const repeat = install(ctx, 'c3', { scope: undefined });
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual(mutating(calls(ctx.config).slice(mark2)), []);
  assert.equal(readFileSync(receiptPath, 'utf8'), receiptBytes, 'repeat preserves receipt bytes');
  assert.deepEqual(stateFiles(), filesBefore, 'no new backup on repeat');
  assert.equal(receipt(ctx).previous.marketplace, old.marketplace, 'repeat keeps the recovery record');
  unrelatedKept(ctx);
});

test('a tampered candidate 2 marketplace source is not trusted for the upgrade', () => {
  const ctx = setup();
  assert.equal(install(ctx, 'c2').status, 0);
  const old = receipt(ctx);
  writeFileSync(join(old.marketplace, 'thorvision-framelab/hooks/register.js'), '// tampered\n');
  const mark = calls(ctx.config).length;
  const refused = install(ctx, 'c3');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /different source/);
  assert.deepEqual(mutating(calls(ctx.config).slice(mark)), []);
  assert.deepEqual(receipt(ctx), old, 'receipt unchanged');
  unrelatedKept(ctx);
});

test('fresh candidate 3 install and repeat; a stale cache with the same version is refreshed', () => {
  const ctx = setup({ scope: 'local' });
  const first = install(ctx, 'c3');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(receipt(ctx).scope, 'local');
  assert.equal(receipt(ctx).previous, undefined);
  const mark = calls(ctx.config).length;
  assert.equal(install(ctx, 'c3').status, 0);
  assert.deepEqual(mutating(calls(ctx.config).slice(mark)), []);
  // Version alone is insufficient: damaged cached hook bytes trigger a reinstall.
  writeFileSync(join(ours(ctx).installPath, 'hooks/register.js'), '// stale\n');
  const repaired = install(ctx, 'c3');
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(hook(ctx), /candidate3/);
  unrelatedKept(ctx);
});

test('interrupted upgrade (plugin uninstalled, install failed) resumes on rerun or restores candidate 2', () => {
  for (const finish of ['resume', 'restore']) {
    const ctx = setup();
    assert.equal(install(ctx, 'c2').status, 0);
    const old = receipt(ctx);
    const failed = install(ctx, 'c3', { env: { FAKE_CLAUDE_FAIL: 'plugin install' } });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /Rerun the same installer command to resume/);
    assert.match(failed.stderr, /--restore-previous/);
    assert.equal(ours(ctx), undefined, 'partial state: plugin uninstalled');
    const journal = readJson(join(ctx.workspace, '.thorvision/claude-mod-transition.json'));
    assert.deepEqual(journal.steps.map(item => item.step), ['marketplace-repointed', 'plugin-uninstalled-keep-data']);
    assert.deepEqual(receipt(ctx), old, 'receipt unchanged until success');
    if (finish === 'resume') {
      const resumed = install(ctx, 'c3');
      assert.equal(resumed.status, 0, resumed.stderr);
      assert.match(hook(ctx), /candidate3/);
      assert.equal(receipt(ctx).previous.marketplace, old.marketplace);
    } else {
      const restored = node(join(ctx.c3.bundle, 'claude/install-claude-mod.mjs'), ['--restore-previous', '--workspace', ctx.workspace,
        '--config-dir', ctx.config, '--claude', fakeClaude]);
      assert.equal(restored.status, 0, restored.stderr);
      assert.match(hook(ctx), /candidate2/);
      assert.equal(receipt(ctx).marketplace, old.marketplace);
      assert.equal(state(ctx).configs[old.pluginId].bridge_dir, ctx.c2.runtime.replace(/\\/g, '/'));
      assert.match(readFileSync(old.startupSkill.path, 'utf8'), /candidate2/);
      // And upgrading again afterwards still works.
      assert.equal(install(ctx, 'c3').status, 0);
      assert.match(hook(ctx), /candidate3/);
    }
    assert.ok(!existsSync(join(ctx.workspace, '.thorvision/claude-mod-transition.json')));
    unrelatedKept(ctx);
  }
});

test('a successful upgrade can be rolled back with --restore-previous', () => {
  const ctx = setup();
  assert.equal(install(ctx, 'c2').status, 0);
  assert.equal(install(ctx, 'c3').status, 0);
  const restored = node(join(ctx.c3.bundle, 'claude/install-claude-mod.mjs'), ['--restore-previous', '--workspace', ctx.workspace,
    '--config-dir', ctx.config, '--claude', fakeClaude]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(hook(ctx), /candidate2/);
  unrelatedKept(ctx);
});

test('foreign or unowned sources are refused without changing Claude state', () => {
  // 1. Same marketplace name pointing at a folder this workspace never recorded.
  const ctx = setup();
  assert.equal(install(ctx, 'c2').status, 0);
  const value = state(ctx);
  const entry = Object.values(value.marketplaces).find(item => item.name.startsWith('thorvision-framelab-'));
  const foreign = join(ctx.root, 'foreign');
  mkdirSync(join(foreign, '.claude-plugin'), { recursive: true });
  writeFileSync(join(foreign, '.claude-plugin/marketplace.json'), JSON.stringify({ name: entry.name, plugins: [] }));
  entry.path = foreign;
  writeFileSync(join(ctx.config, 'fake-state.json'), JSON.stringify(value, null, 2));
  const mark = calls(ctx.config).length;
  const refused = install(ctx, 'c3');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /different source/);
  assert.deepEqual(mutating(calls(ctx.config).slice(mark)), []);

  // 2. A receipt naming a marketplace outside the workspace's managed folder is not trusted.
  const second = setup();
  assert.equal(install(second, 'c2').status, 0);
  const path = join(second.workspace, '.thorvision/claude-mod-install.json');
  const tampered = readJson(path);
  const outside = join(second.root, 'elsewhere', tampered.marketplace.split(/[\\/]/).slice(-2).join('/'));
  mkdirSync(join(outside, '.claude-plugin'), { recursive: true });
  writeFileSync(join(outside, '.claude-plugin/marketplace.json'), readFileSync(join(tampered.marketplace, '.claude-plugin/marketplace.json')));
  const st = state(second);
  Object.values(st.marketplaces).find(item => item.name.startsWith('thorvision-framelab-')).path = outside;
  writeFileSync(join(second.config, 'fake-state.json'), JSON.stringify(st, null, 2));
  tampered.marketplace = outside;
  writeFileSync(path, JSON.stringify(tampered, null, 2));
  const mark2 = calls(second.config).length;
  assert.notEqual(install(second, 'c3').status, 0);
  assert.deepEqual(mutating(calls(second.config).slice(mark2)), []);

  // 3. Another FrameLab plugin id already installed.
  const third = setup();
  const st3 = state(third);
  st3.plugins['framelab@someone-else|user|'] = { id: 'framelab@someone-else', version: '0.1.0', scope: 'user', enabled: true, installPath: join(third.config, 'x') };
  writeFileSync(join(third.config, 'fake-state.json'), JSON.stringify(st3, null, 2));
  const refused3 = install(third, 'c3');
  assert.notEqual(refused3.status, 0);
  assert.match(refused3.stderr, /Another FrameLab mod/);
  assert.deepEqual(mutating(calls(third.config)), []);

  // 4. An explicit scope different from the recorded scope.
  const fourth = setup();
  assert.equal(install(fourth, 'c2').status, 0);
  const mark4 = calls(fourth.config).length;
  const refused4 = install(fourth, 'c3', { scope: 'local' });
  assert.notEqual(refused4.status, 0);
  assert.match(refused4.stderr, /uses user scope/);
  assert.deepEqual(mutating(calls(fourth.config).slice(mark4)), []);
});

test('a Claude CLI that cannot re-point marketplaces fails with the recovery path and no plugin change', () => {
  const ctx = setup();
  assert.equal(install(ctx, 'c2').status, 0);
  const failed = install(ctx, 'c3', { env: { FAKE_CLAUDE_NO_REPOINT: '1' } });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /restore-previous/);
  assert.match(hook(ctx), /candidate2/, 'previous plugin remains installed');
  assert.equal(install(ctx, 'c3').status, 0, 'rerun with a capable CLI resumes');
  assert.match(hook(ctx), /candidate3/);
});

function seedLegacyName(ctx) {
  const portable = join(ctx.root, 'legacy-portable');
  const files = marketplaceFiles('legacy-0.3.19', false, false, true);
  const marketFile = '.claude-plugin/marketplace.json';
  const pluginFile = 'thorvision-framelab/.claude-plugin/plugin.json';
  const manifest = JSON.parse(files[marketFile]);
  manifest.plugins[0].name = 'thorvision-framelab';
  files[marketFile] = pretty(manifest);
  files[pluginFile] = pretty({ ...JSON.parse(files[pluginFile]), name: 'thorvision-framelab', version: '0.3.19' });
  files['thorvision-framelab/skills/start/SKILL.md'] = '---\nname: framelab-start\n---\n';
  write(portable, files);
  const entries = Object.fromEntries(Object.entries(treeBytes(portable)).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([path, bytes]) => [path, sha256(bytes)]));
  const sourceSha256 = sha256(pretty(entries));
  const ws = process.platform === 'win32' ? ctx.workspace.toLowerCase() : ctx.workspace;
  const marketplaceName = `thorvision-framelab-${sha256(ws).slice(0, 12)}`;
  const marketplace = join(ctx.workspace, '.thorvision/claude-mod', sourceSha256.slice(0, 16), 'marketplace');
  const pluginId = `thorvision-framelab@${marketplaceName}`;
  write(marketplace, { ...files, [marketFile]: pretty({ ...manifest, name: marketplaceName }) });
  const runtime = ctx.c2.runtime;
  const run = args => node(fakeClaude, args, { CLAUDE_CONFIG_DIR: ctx.config }, ctx.workspace);
  assert.equal(run(['plugin', 'marketplace', 'add', marketplace, '--scope', 'user']).status, 0);
  assert.equal(run(['plugin', 'install', pluginId, '--scope', 'user', '--config', `bridge_dir=${runtime}`,
    '--config', `device_url=${device}`, '--config', `workspace=${ctx.workspace}`]).status, 0);
  const legacy = { schema: 'thorvision.claude-mod-install/1', installed: true, pluginId, marketplace, sourceSha256,
    runtime, workspace: ctx.workspace, deviceUrl: device, scope: 'user', next: 'Use the former plugin command.' };
  write(ctx.workspace, { '.thorvision/claude-mod-install.json': pretty(legacy), 'experiment.txt': 'keep experiment' });
  return legacy;
}

const restore = (ctx, env = {}) => node(join(ctx.c3.bundle, 'claude/install-claude-mod.mjs'), ['--restore-previous', '--workspace', ctx.workspace,
  '--config-dir', ctx.config, '--claude', fakeClaude], env);

function assertSingleFrameLab(ctx, id) {
  assert.deepEqual(Object.values(state(ctx).plugins).filter(item => /^(?:framelab|thorvision-framelab)@/.test(item.id)).map(item => item.id), [id]);
  unrelatedKept(ctx);
}

test('legacy-named user plugin migrates in its original workspace, repeats, and can be restored', () => {
  const ctx = setup();
  const legacy = seedLegacyName(ctx);
  const mark = calls(ctx.config).length;
  const result = install(ctx, 'c3');
  assert.equal(result.status, 0, result.stderr);
  const upgraded = receipt(ctx);
  assert.equal(upgraded.pluginId, legacy.pluginId.replace(/^thorvision-framelab@/, 'framelab@'));
  assert.equal(upgraded.previous.receipt.pluginId, legacy.pluginId);
  assert.ok(!JSON.stringify(upgraded).includes(device), 'the legacy address is read without error and dropped');
  assertSingleFrameLab(ctx, upgraded.pluginId);
  assert.deepEqual(mutating(calls(ctx.config).slice(mark)).map(args => args.slice(0, 3)), [
    ['plugin', 'uninstall', legacy.pluginId], ['plugin', 'marketplace', 'add'], ['plugin', 'install', upgraded.pluginId],
  ]);
  assert.ok(calls(ctx.config).find(args => args[1] === 'uninstall' && args.includes('--keep-data')));
  assert.equal(readFileSync(join(ctx.workspace, 'experiment.txt'), 'utf8'), 'keep experiment');
  const repeat = calls(ctx.config).length;
  assert.equal(install(ctx, 'c3').status, 0);
  assert.deepEqual(mutating(calls(ctx.config).slice(repeat)), []);
  assert.deepEqual(receipt(ctx), upgraded);
  const back = restore(ctx);
  assert.equal(back.status, 0, back.stderr);
  assertSingleFrameLab(ctx, legacy.pluginId);
  assert.equal(receipt(ctx).marketplace, legacy.marketplace);
  assert.ok(!existsSync(join(ctx.workspace, '.claude/skills/start-framelab/SKILL.md')));
});

test('legacy rename can resume or restore after the new plugin installation failed', () => {
  for (const finish of ['resume', 'restore']) {
    const ctx = setup();
    const legacy = seedLegacyName(ctx);
    const failed = install(ctx, 'c3', { env: { FAKE_CLAUDE_FAIL: 'plugin install framelab@' } });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /--restore-previous/);
    assert.deepEqual(receipt(ctx), legacy);
    const completed = finish === 'resume' ? install(ctx, 'c3') : restore(ctx);
    assert.equal(completed.status, 0, completed.stderr);
    assertSingleFrameLab(ctx, receipt(ctx).pluginId);
    assert.ok(!existsSync(join(ctx.workspace, '.thorvision/claude-mod-transition.json')));
  }
});

test('a legacy user plugin blocks a fresh workspace and a changed legacy source is preserved', () => {
  const ctx = setup();
  const legacy = seedLegacyName(ctx);
  const workspace = join(ctx.root, 'Different workspace');
  mkdirSync(workspace);
  const start = calls(ctx.config).length;
  const fresh = install({ ...ctx, workspace }, 'c3');
  assert.notEqual(fresh.status, 0);
  assert.match(fresh.stderr, /original FrameLab workspace and scope/);
  writeFileSync(join(legacy.marketplace, 'thorvision-framelab/hooks/register.js'), '// saved local edit\n');
  const changed = install(ctx, 'c3');
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /cannot verify ownership/);
  assert.deepEqual(mutating(calls(ctx.config).slice(start)), []);
  assertSingleFrameLab(ctx, legacy.pluginId);
});
