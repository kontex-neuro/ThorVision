import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installCloseSkill, planCloseSkill, removeCloseSkill } from './startup-skill.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const TEXT = '---\nname: close-framelab\n---\nbody\n';
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'close-skill-'));
  const source = join(root, 'src.md'); writeFileSync(source, TEXT);
  const configDir = join(root, 'cfg');
  const ws = name => { const dir = join(root, name); mkdirSync(dir, { recursive: true }); return dir; };
  return { root, source, configDir, ws, done: () => rmSync(root, { recursive: true, force: true }) };
}
const install = (e, scope, workspace) => installCloseSkill(planCloseSkill({ scope, workspace, configDir: e.configDir, source: e.source }));

test('local removal deletes only the managed file and never a sidecar', () => {
  const e = setup(); try {
    const w = e.ws('a'); const rec = install(e, 'local', w);
    const sidecar = join(w, '.claude/skills/close-framelab/.framelab-managed.json'); writeFileSync(sidecar, 'user data');
    assert.equal(removeCloseSkill(rec, w, { scope: 'local', configDir: e.configDir }).removed, true);
    assert.equal(existsSync(rec.path), false); assert.equal(readFileSync(sidecar, 'utf8'), 'user data');
  } finally { e.done(); }
});

test('refuses a recorded path outside the managed location', () => {
  const e = setup(); try {
    const w = e.ws('a'); install(e, 'local', w);
    const foreign = join(e.root, 'foreign.md'); writeFileSync(foreign, TEXT);
    const out = removeCloseSkill({ path: foreign, sha256: sha(TEXT) }, w, { scope: 'local', configDir: e.configDir });
    assert.deepEqual([out.removed, out.reason], [false, 'path-mismatch']); assert.equal(existsSync(foreign), true);
  } finally { e.done(); }
});

test('refuses a modified local file', () => {
  const e = setup(); try {
    const w = e.ws('a'); const rec = install(e, 'local', w); writeFileSync(rec.path, 'edited');
    assert.equal(removeCloseSkill(rec, w, { scope: 'local' }).reason, 'modified'); assert.equal(readFileSync(rec.path, 'utf8'), 'edited');
  } finally { e.done(); }
});

test('shared skill survives until the last workspace releases it', () => {
  const e = setup(); try {
    const a = e.ws('a'), b = e.ws('b'); const rec = install(e, 'user', a); install(e, 'user', b);
    const opts = { scope: 'user', configDir: e.configDir };
    assert.equal(removeCloseSkill(rec, a, opts).reason, 'shared'); assert.equal(existsSync(rec.path), true);
    assert.equal(removeCloseSkill(rec, a, opts).reason, 'invalid-owner');
    assert.equal(removeCloseSkill(rec, b, opts).removed, true); assert.equal(existsSync(rec.path), false);
  } finally { e.done(); }
});

test('malformed or foreign shared owner data is preserved', () => {
  const e = setup(); try {
    const a = e.ws('a'); const rec = install(e, 'user', a);
    const sidecar = join(e.configDir, 'skills/close-framelab/.framelab-managed.json');
    for (const bad of ['{', JSON.stringify({ schema: 'x', sha256: sha(TEXT), workspaces: [a] }), JSON.stringify({ schema: 'thorvision.close-skill/1', sha256: 'zz', workspaces: [a] }),
      JSON.stringify({ schema: 'thorvision.close-skill/1', sha256: sha(TEXT), workspaces: [e.ws('other')] })]) {
      writeFileSync(sidecar, bad);
      assert.equal(removeCloseSkill(rec, a, { scope: 'user', configDir: e.configDir }).removed, false);
      assert.equal(existsSync(rec.path), true); assert.equal(readFileSync(sidecar, 'utf8'), bad);
    }
    writeFileSync(sidecar, '{');
    assert.throws(() => install(e, 'user', a), /ownership record is invalid/);
  } finally { e.done(); }
});

test('dangling link in a managed component is refused', () => {
  const e = setup(); try {
    const w = e.ws('a'); mkdirSync(join(w, '.claude/skills'), { recursive: true });
    try { symlinkSync(join(e.root, 'nowhere'), join(w, '.claude/skills/close-framelab'), 'junction'); } catch { return; }
    assert.throws(() => planCloseSkill({ scope: 'local', workspace: w, configDir: e.configDir, source: e.source }), /link/);
  } finally { e.done(); }
});

test('install refuses when the file changed after planning', () => {
  const e = setup(); try {
    const w = e.ws('a'); const plan = planCloseSkill({ scope: 'local', workspace: w, configDir: e.configDir, source: e.source });
    mkdirSync(plan.folder, { recursive: true }); writeFileSync(plan.path, 'user file');
    assert.throws(() => installCloseSkill(plan), /changed since planning/); assert.equal(readFileSync(plan.path, 'utf8'), 'user file');
  } finally { e.done(); }
});
