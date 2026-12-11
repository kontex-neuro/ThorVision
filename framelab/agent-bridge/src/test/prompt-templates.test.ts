import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { PromptTemplateStore } from '../prompt-templates.js';

it('loads the exact reusable text across workspace sessions and devices, independently of draft edits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'framelab-templates-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const store = new PromptTemplateStore(root);
  const { template } = await store.create({ name: '  Arena zone  ', text: '  Use [region of selected camera]\n  Keep this spacing.\n' });
  assert.equal(template.name, 'Arena zone');
  const peer = new PromptTemplateStore(root);
  assert.deepEqual(await peer.list(), [template]);
  const next = (await peer.update({ ...template, name: 'Arena overhead' })).template;
  assert.equal(next.revision, 2);
  assert.equal(next.text, template.text);
  assert.deepEqual(await store.list(), [next]);
  await assert.rejects(store.remove(template), /changed/);
  await store.remove(next);
  assert.deepEqual(await new PromptTemplateStore(root).list(), []);
});

it('allows exactly one claimant for case-folded duplicate names and rejects overlapping revisions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'framelab-template-race-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const a = new PromptTemplateStore(root), b = new PromptTemplateStore(root);
  const both = await Promise.allSettled([a.create({ name: 'Arena', text: 'first' }), b.create({ name: 'arena', text: 'second' })]);
  assert.equal(both.filter(x => x.status === 'fulfilled').length, 1);
  const [template] = await a.list();
  const mutations = await Promise.allSettled([a.update({ ...template, text: 'changed A' }), b.update({ ...template, text: 'changed B' })]);
  assert.equal(mutations.filter(x => x.status === 'fulfilled').length, 1);
  const saved = await b.list(); assert.equal(saved.length, 1);
  assert.equal(saved[0].revision, 2);
  assert.deepEqual(saved, await new PromptTemplateStore(root).list());
});

it('rejects invalid input and failed persistence without reporting a new entry', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'framelab-template-failure-'));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const store = new PromptTemplateStore(temp);
  for (const fields of [{ name: '  ', text: 'valid' }, { name: 'x'.repeat(61), text: 'valid' }, { name: 'name', text: ' \n' }])
    await assert.rejects(store.create(fields));
  assert.deepEqual(await store.list(), []);
  await writeFile(join(temp, '.framelab-state'), 'blocks directory creation');
  await assert.rejects(store.create({ name: 'No partial save', text: 'valid' }));
  await rm(join(temp, '.framelab-state'));
  assert.deepEqual(await store.list(), []);
});

it('reuses only FrameLab-marked geometry while keeping human text and immutable submission intact', () => {
  const js = readFileSync(new URL('../../plugins/thorvision-framelab/hooks/prompt-binding.js', import.meta.url), 'utf8') +
  readFileSync(new URL('../../control-ui/starters.js', import.meta.url), 'utf8');
  const helpers = runInNewContext(js + '; FrameLabStarters');
  const region = { kind: 'polygon', source: [640, 480], points: [[0, 0], [1, 0], [.5, .8]] };
  const first = { id: 'camera-B', region }, second = { id: 'camera-A', region };
  const draft = '  Use [region of selected camera].\nMy second point is [1,0].\n  ';
  const generated = helpers.bindPrompt(draft, first, 'Bench B');
  const submitted = '  ' + generated + '\nAlso keep the previous line.';
  const reused = helpers.draftFromSubmission(submitted);
  assert.equal(reused, '  ' + draft + '\nAlso keep the previous line.');
  const other = helpers.bindPrompt(reused, second, 'Bench A');
  assert.match(other, /camera-A/);
  assert.doesNotMatch(other, /camera-B/);
  assert.match(submitted, /camera-B/);
  const ordinary = 'My own coordinates: [[0,0],[1,0],[0,1]].';
  const automatic = helpers.bindPrompt(ordinary, first, 'Bench B');
  assert.equal(helpers.draftFromSubmission(automatic + '\nAdditional instruction.'), ordinary + '\nAdditional instruction.');
  assert.equal(helpers.draftFromSubmission(ordinary), ordinary);
  assert.ok(helpers.regionPromptProblem(draft, { id: 'no-region' }));
  assert.ok(helpers.regionPromptProblem(draft, { ...second, regionNeedsReview: true }));
  assert.equal(helpers.regionPromptProblem(draft, second), '');
});
