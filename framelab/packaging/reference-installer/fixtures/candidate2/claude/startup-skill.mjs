import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const hash = text => createHash('sha256').update(text).digest('hex');

export function planStartupSkill(workspace, source, previous) {
  const root = resolve(workspace);
  let path = root;
  for (const part of ['.claude', 'skills', 'start-framelab', 'SKILL.md']) {
    path = join(path, part);
    if (existsSync(path) && lstatSync(path).isSymbolicLink())
      throw new Error('The /start-framelab skill path contains a link; review it before installation.');
  }
  const text = readFileSync(source, 'utf8');
  if (!/^name: start-framelab\s*$/m.test(text)) throw new Error('The packaged startup skill must be named start-framelab.');
  const sha256 = hash(text);
  const current = existsSync(path) ? hash(readFileSync(path, 'utf8')) : undefined;
  if (current && current !== sha256 && (previous?.path !== path || previous?.sha256 !== current))
    throw new Error('An unmanaged or changed /start-framelab skill exists. Preserve it and review the conflict before installation.');
  return { path, text, sha256, changed: current !== sha256 };
}

export function installStartupSkill(plan) {
  if (plan.changed) {
    mkdirSync(dirname(plan.path), { recursive: true });
    if (existsSync(plan.path)) copyFileSync(plan.path, `${plan.path}.before-framelab-${Date.now()}-${process.hrtime.bigint()}.bak`);
    writeFileSync(plan.path, plan.text, 'utf8');
  }
  return { path: plan.path, sha256: plan.sha256 };
}
