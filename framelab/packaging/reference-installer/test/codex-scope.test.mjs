// Offline tests: candidate 2 Codex project install -> candidate 3 --codex-scope both, repeat, refusals.
// Every run uses an isolated --home, so the Codex user configuration is HOME/.codex/config.toml.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { blockText } from '../codex/codex-config.mjs';
import { node, readJson, rootBundle, temp } from './helpers.mjs';

// Candidate 2 took and recorded a device address; current installs take none.
const device = 'http://192.168.1.20:8000/framelab';
const TOP = '# personal settings\nmodel = "gpt-5"\n\n[profiles.fast]\nmodel = "gpt-5-mini"\n\n';
const BOTTOM = '\n[mcp_servers.other]\ncommand = "other-tool"\nargs = ["--keep"]\n';
const LEGACY = '# BEGIN THORVISION MCP (managed)\n[mcp_servers.thorvision]\n';

function setup() {
  const root = temp('framelab-codex-');
  const ctx = { root, home: join(root, 'home'), workspace: join(root, 'Codex workspace'),
    c2: rootBundle(join(root, 'candidate2'), 'c2', 'candidate2').root, c3: rootBundle(join(root, 'candidate3'), 'c3').root };
  mkdirSync(ctx.workspace, { recursive: true });
  ctx.user = join(ctx.home, '.codex/config.toml');
  ctx.receipt = join(ctx.workspace, '.thorvision/framelab-distribution.json');
  ctx.project = join(ctx.workspace, '.codex/config.toml');
  return ctx;
}

const install = (ctx, which, extra = [], workspace = ctx.workspace) => node(join(ctx[which], 'install-framelab.mjs'),
  ['--agent', 'codex', '--workspace', workspace, ...(which === 'c2' ? ['--device-url', device] : []), '--home', ctx.home, ...extra],
  { CODEX_HOME: join(ctx.root, 'must-not-be-used'), THORVISION_CAMERA: '' });
// ADDRESS reproduces a registration written by an earlier release.
const entry = (runtime, workspace, address) => ({ command: process.execPath,
  args: [join(runtime, 'bin', 'thorvision-framelab.mjs'), 'serve', '--workspace', workspace, ...(address ? ['--device-url', address] : [])] });
const bytes = path => existsSync(path) ? readFileSync(path, 'utf8') : null;
const backups = dir => existsSync(dir) ? readdirSync(dir).filter(name => name.includes('.before-framelab-')) : [];

test('candidate 2 user registration migrates to the managed --codex-scope both block; repeat is byte-identical', () => {
  const ctx = setup();
  const first = install(ctx, 'c2');
  assert.equal(first.status, 0, first.stderr);
  const old = readJson(ctx.receipt);
  // A candidate 2 era user registration for this workspace (legacy markers and table name).
  assert.equal(old.deviceUrl, device);
  const oldEntry = entry(old.runtime, ctx.workspace, device);
  // Windows launchers may report the same executable with a different path case.
  if (process.platform === 'win32') oldEntry.command = oldEntry.command.toUpperCase();
  const legacy = blockText(oldEntry).replace(/^.*\n.*\n/, LEGACY).replace(/END THORVISION FRAMELAB/, 'END THORVISION');
  mkdirSync(join(ctx.home, '.codex'), { recursive: true });
  writeFileSync(ctx.user, TOP + legacy + BOTTOM);

  const upgraded = install(ctx, 'c3', ['--codex-scope', 'both']);
  assert.equal(upgraded.status, 0, upgraded.stderr);
  const current = readJson(ctx.receipt);
  assert.notEqual(current.runtime, old.runtime);
  assert.equal(current.codexScope, 'both');
  assert.equal(current.previousInstallation.runtime, old.runtime);
  assert.equal(bytes(ctx.user), TOP + blockText(entry(current.runtime, ctx.workspace)) + BOTTOM, 'only the managed block changed');
  assert.equal(current.deviceUrl, undefined, 'the recorded address is dropped');
  assert.ok(!bytes(ctx.project).includes(device) && !bytes(ctx.user).includes(device));
  assert.ok(!existsSync(join(ctx.root, 'must-not-be-used')), 'isolated --home ignores CODEX_HOME');

  // Repeat without --codex-scope keeps the recorded scope and rewrites nothing.
  const before = { user: bytes(ctx.user), project: bytes(ctx.project), receipt: bytes(ctx.receipt),
    userBackups: backups(join(ctx.home, '.codex')), receiptBackups: backups(join(ctx.workspace, '.thorvision')) };
  const repeat = install(ctx, 'c3');
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.deepEqual({ user: bytes(ctx.user), project: bytes(ctx.project), receipt: bytes(ctx.receipt),
    userBackups: backups(join(ctx.home, '.codex')), receiptBackups: backups(join(ctx.workspace, '.thorvision')) }, before);
});

test('a modified managed block is refused and every file is preserved', () => {
  const ctx = setup();
  assert.equal(install(ctx, 'c3', ['--codex-scope', 'both']).status, 0);
  const edited = bytes(ctx.user).replace('"serve"', '"serve","--verbose"');
  writeFileSync(ctx.user, edited);
  const receipt = bytes(ctx.receipt);
  const refused = install(ctx, 'c3');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /differs from this workspace installation/);
  assert.equal(bytes(ctx.user), edited);
  assert.equal(bytes(ctx.receipt), receipt);
});

test('foreign FrameLab registrations are refused before any install with unrelated settings preserved', () => {
  const cases = {
    'another workspace': ctx => TOP + blockText(entry(join(ctx.root, 'elsewhere-runtime'), join(ctx.root, 'other workspace'))) + BOTTOM,
    'unmanaged table': () => TOP + BOTTOM + '\n[mcp_servers.framelab]\ncommand = "node"\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    const ctx = setup();
    mkdirSync(join(ctx.home, '.codex'), { recursive: true });
    const original = text(ctx);
    writeFileSync(ctx.user, original);
    const refused = install(ctx, 'c3', ['--codex-scope', 'both']);
    assert.notEqual(refused.status, 0, name);
    assert.match(refused.stderr, /User configuration was preserved|No configuration was changed/, name);
    assert.equal(bytes(ctx.user), original, name);
    assert.deepEqual(backups(join(ctx.home, '.codex')), [], name);
    assert.ok(!existsSync(join(ctx.workspace, '.thorvision')) && !existsSync(ctx.project), `${name}: nothing installed`);
  }
});

test('no device address is needed or stored, and the old address option is refused without changes', () => {
  const ctx = setup();
  const run = extra => node(join(ctx.c3, 'install-framelab.mjs'), [
    '--agent', 'codex', '--workspace', ctx.workspace, '--home', ctx.home, '--codex-scope', 'both', ...extra,
  ]);
  const first = run([]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readJson(ctx.receipt).deviceUrl, undefined);
  assert.equal(readJson(ctx.receipt).checks.desktop, 'not-checked');
  for (const path of [ctx.project, ctx.user]) assert.ok(!bytes(path).includes('--device-url'), path);

  const before = { project: bytes(ctx.project), user: bytes(ctx.user), receipt: bytes(ctx.receipt) };
  const refused = run(['--device-url', device]);
  assert.notEqual(refused.status, 0);
  assert.equal(refused.stderr.trim(), 'FrameLab no longer needs a device address: ThorVision Desktop connects to the device.');
  assert.deepEqual({ project: bytes(ctx.project), user: bytes(ctx.user), receipt: bytes(ctx.receipt) }, before);
});
