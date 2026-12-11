import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installStartupSkill, planStartupSkill } from '../startup-skill.mjs';

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), 'framelab-startup-'));
  const source = join(workspace, 'packaged-skill.md');
  writeFileSync(source, '---\nname: start-framelab\ndisable-model-invocation: true\n---\nOpen FrameLab.\n');
  return { workspace, source };
}

test('fresh startup skill is project-local and repeated installation is unchanged', () => {
  const { workspace, source } = fixture();
  const receipt = installStartupSkill(planStartupSkill(workspace, source));
  assert.equal(receipt.path, join(workspace, '.claude/skills/start-framelab/SKILL.md'));
  assert.equal(readFileSync(receipt.path, 'utf8'), readFileSync(source, 'utf8'));
  const repeated = planStartupSkill(workspace, source, receipt);
  assert.equal(repeated.changed, false);
  installStartupSkill(repeated);
  assert.deepEqual(readdirSync(join(workspace, '.claude/skills/start-framelab')), ['SKILL.md']);
});

test('an unrelated or user-edited startup skill is preserved', () => {
  const { workspace, source } = fixture();
  const folder = join(workspace, '.claude/skills/start-framelab');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), 'User-owned instructions');
  assert.throws(() => planStartupSkill(workspace, source), /unmanaged or changed/);
  assert.equal(readFileSync(join(folder, 'SKILL.md'), 'utf8'), 'User-owned instructions');
  const other = fixture();
  const receipt = installStartupSkill(planStartupSkill(other.workspace, other.source));
  writeFileSync(receipt.path, 'User-edited instructions');
  assert.throws(() => planStartupSkill(other.workspace, other.source, receipt), /unmanaged or changed/);
  assert.equal(readFileSync(receipt.path, 'utf8'), 'User-edited instructions');
});

test('a managed startup skill upgrades with its previous contents backed up', () => {
  const { workspace, source } = fixture();
  const previous = installStartupSkill(planStartupSkill(workspace, source));
  const original = readFileSync(previous.path, 'utf8');
  writeFileSync(source, original + 'Updated instructions.\n');
  const next = installStartupSkill(planStartupSkill(workspace, source, previous));
  assert.notEqual(next.sha256, previous.sha256);
  const backups = readdirSync(join(workspace, '.claude/skills/start-framelab')).filter(name => name.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(workspace, '.claude/skills/start-framelab', backups[0]), 'utf8'), original);
});
