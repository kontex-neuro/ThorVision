import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { atomicWrite } from './panel-state.js';

const name = z.string().trim().min(1, 'Enter a template name.').max(60, 'Use a name of 60 characters or fewer.');
const text = z.string().max(12000, 'Use a prompt of 12,000 characters or fewer.').refine(value => value.trim().length > 0, 'Enter a prompt before saving.');
const reference = z.object({ id: z.uuid(), revision: z.number().int().positive() });
export const templateCreate = z.object({ name, text });
export const templateUpdate = reference.extend(templateCreate.shape);
export const templateDelete = reference;
type Template = z.infer<typeof templateUpdate>;
const entry = z.union([z.object({ template: templateUpdate }), z.object({ removed: reference })]);
type Entry = z.infer<typeof entry>;
const errorCode = (error: unknown) => error instanceof Error && 'code' in error ? error.code : undefined;
const nameKey = (value: string) => value.normalize('NFC').toLowerCase();

/** One immutable mutation per numbered file. Publishing an exclusive link serializes independent
 * bridge processes on the same workspace. A losing writer reloads and checks the entry revision
 * and name again before retrying. A partial or failed write never enters the visible library. */
export class PromptTemplateStore {
  private readonly directory?: string;
  private readonly templates = new Map<string, Template>();
  private revision = 0;
  private pending: Promise<void> = Promise.resolve();

  constructor(workspace: string) {
    if (workspace) this.directory = join(workspace, '.framelab-state', 'prompt-templates-v1');
  }
  private enqueue<T>(fn: () => Promise<T>) {
    const result = this.pending.then(fn);
    this.pending = result.then(() => {}, () => {});
    return result;
  }
  private apply(change: Entry) {
    if ('template' in change) this.templates.set(change.template.id, change.template);
    else this.templates.delete(change.removed.id);
    this.revision++;
  }
  private nextFile() { return join(this.directory!, String(this.revision + 1).padStart(12, '0') + '.json'); }
  private async refresh() {
    if (!this.directory) return;
    for (;;) {
      let value: string;
      try { value = await readFile(this.nextFile(), 'utf8'); }
      catch (error) { if (errorCode(error) === 'ENOENT') return; throw error; }
      this.apply(entry.parse(JSON.parse(value)));
    }
  }
  list() {
    return this.enqueue(async () => {
      await this.refresh();
      return [...this.templates.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    });
  }
  private mutate<T extends Entry>(change: () => T): Promise<T> {
    return this.enqueue(async () => {
      for (;;) {
        await this.refresh();
        const next = change();
        if (this.directory) {
          try { await atomicWrite(this.nextFile(), JSON.stringify(next), true); }
          catch (error) { if (errorCode(error) === 'EEXIST') continue; throw error; }
        }
        this.apply(next);
        return next;
      }
    });
  }
  private ensureName(name: string, id?: string) {
    if ([...this.templates.values()].some(t => t.id !== id && nameKey(t.name) === nameKey(name)))
      throw new Error('A template with this name already exists. Choose another name.');
  }
  private checkRevision({ id, revision }: z.infer<typeof reference>) {
    const template = this.templates.get(id);
    if (!template || template.revision !== revision)
      throw new Error('This template changed or was removed in another panel. Your draft is kept. Save it as a new template or choose the current template to review it.');
  }
  async create(input: z.infer<typeof templateCreate>) {
    const fields = templateCreate.parse(input), id = randomUUID();
    return this.mutate(() => {
      this.ensureName(fields.name);
      return { template: { id, revision: 1, ...fields } };
    });
  }
  async update(input: Template) {
    const template = templateUpdate.parse(input);
    return this.mutate(() => {
      this.checkRevision(template);
      this.ensureName(template.name, template.id);
      return { template: { ...template, revision: template.revision + 1 } };
    });
  }
  async remove(input: z.infer<typeof reference>) {
    const removed = templateDelete.parse(input);
    await this.mutate(() => { this.checkRevision(removed); return { removed }; });
    return { deleted: true };
  }
}
