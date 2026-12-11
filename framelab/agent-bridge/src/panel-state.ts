import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { link, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { regionRequest, type CameraRegion } from './camera-region.js';

export type PanelSlots = [string | null, string | null];
const MAX_FORMATS = 64;
const STALE_TEMPORARY_MS = 60 * 60 * 1000;
const RENAME_RETRIES = [10, 25, 50, 100, 200];
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN']);
const stableId = z.string().min(1).max(1024);
const choiceId = z.string().regex(/^[a-f0-9]{64}$/);
const slotsInput = z.tuple([stableId.nullable(), stableId.nullable()]);
/** Version-1 file kept at the original path so older bridges keep reading the same slots. Newer
 * bridges only rewrite `slots`; `formats` is legacy data carried through unchanged. */
const stored = z.object({
  version: z.literal(1),
  device: z.string(),
  slots: slotsInput.nullable(),
  formats: z.record(stableId, choiceId),
});
const storedFormat = z.object({ version: z.literal(1), device: z.string(), camera: stableId, choice: choiceId });
const storedRegion = regionRequest.extend({ version: z.literal(1), device: z.string() });
type Stored = z.infer<typeof stored>;
type Pending<T> = { value: T };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Device-specific panel selections and formats, private to the workspace and kept across bridge
 * ports, restarts and concurrent workbenches. Each mutable field lives in its own atomically
 * replaced file (slots in `panel-<key>.json`, one file per camera format under `panel-<key>/`),
 * so independent writers never overwrite each other's unrelated choices. Reads consult disk, so
 * every instance observes preferences committed by others; a write that fails is rejected and
 * never reported as applied. */
export class PanelStateStore {
  private readonly file?: string;
  private readonly formatsDir?: string;
  private readonly profilesDir?: string;
  private readonly regionsDir?: string;
  private readonly memoryRegions = new Map<string, CameraRegion>();
  private readonly memoryProfiles = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();
  /** Memory-only state (workspace '') and the last good disk reads used when a file is transiently unreadable. */
  private knownSlots: PanelSlots | null = null;
  private knownFormats = new Map<string, string>();
  /** Local writes not yet settled, shown to this instance only (read-your-writes). */
  private pendingSlots?: Pending<PanelSlots>;
  private pendingFormats = new Map<string, Pending<string>>();

  constructor(workspace: string, private readonly device: string) {
    if (!workspace) return;
    const key = hash(device).slice(0, 32);
    this.file = join(workspace, '.framelab-state', `panel-${key}.json`);
    this.formatsDir = join(workspace, '.framelab-state', `panel-${key}`, 'formats');
    this.regionsDir = join(workspace, '.framelab-state', `panel-${key}`, 'regions');
    this.profilesDir = join(workspace, '.framelab-state', `panel-${key}`, 'profiles');
  }

  get path() { return this.file; }

  get slots(): PanelSlots | null {
    const value = this.pendingSlots ? this.pendingSlots.value : this.readSlots();
    return value ? [...value] as PanelSlots : null;
  }

  format(camera: string): string | undefined {
    const pending = this.pendingFormats.get(camera);
    if (pending) return pending.value;
    if (!this.formatsDir) return this.knownFormats.get(camera);
    try {
      const parsed = storedFormat.safeParse(JSON.parse(readFileSync(this.formatFile(camera), 'utf8')));
      if (parsed.success && parsed.data.device === this.device && parsed.data.camera === camera) {
        this.knownFormats.set(camera, parsed.data.choice);
        return parsed.data.choice;
      }
      // Foreign or malformed content is ignored; fall through to legacy data.
    } catch (error) {
      if (code(error) !== 'ENOENT' && this.knownFormats.has(camera)) return this.knownFormats.get(camera);
    }
    const legacy = this.readLegacy();
    return legacy && Object.hasOwn(legacy.formats, camera) ? legacy.formats[camera] : undefined;
  }

  region(camera: string): CameraRegion | null {
    if (!this.regionsDir) return this.memoryRegions.get(camera) ?? null;
    try {
      const parsed = storedRegion.safeParse(JSON.parse(readFileSync(join(this.regionsDir, hash(camera) + '.json'), 'utf8')));
      return parsed.success && parsed.data.camera === camera && parsed.data.device === this.device ? parsed.data.region : null;
    } catch (error) {
      if (code(error) === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async setRegion(camera: string, region: CameraRegion | null): Promise<void> {
    const entry = storedRegion.parse({ version: 1, device: this.device, camera, region });
    if (!this.regionsDir) {
      if (entry.region) this.memoryRegions.set(camera, entry.region);
      else this.memoryRegions.delete(camera);
      return;
    }
    const file = join(this.regionsDir, hash(camera) + '.json');
    const result = this.writes.then(() => atomicWrite(file, JSON.stringify(entry)));
    this.writes = result.catch(() => {});
    await result;
  }

  setSlots(slots: PanelSlots): Promise<void> {
    const parsed = slotsInput.safeParse(slots);
    if (!parsed.success) return Promise.reject(new TypeError('Invalid panel slots'));
    const value = [...parsed.data] as PanelSlots;
    const file = this.file;
    if (!file) { this.knownSlots = value; return Promise.resolve(); }
    const pending = { value };
    this.pendingSlots = pending;
    return this.enqueue(async () => {
      // Carry legacy formats through so older bridges sharing this file keep them.
      const legacy = await readFile(file, 'utf8').then((text) => stored.safeParse(JSON.parse(text))).catch(() => undefined);
      const formats = legacy?.success && legacy.data.device === this.device ? legacy.data.formats : {};
      const body: Stored = { version: 1, device: this.device, slots: value, formats };
      await atomicWrite(file, JSON.stringify(body));
      this.knownSlots = value;
    }, () => { if (this.pendingSlots === pending) this.pendingSlots = undefined; });
  }

  setFormat(camera: string, choice: string): Promise<void> {
    if (!stableId.safeParse(camera).success || !choiceId.safeParse(choice).success)
      return Promise.reject(new TypeError('Invalid panel format selection'));
    if (!this.formatsDir) {
      this.knownFormats.delete(camera);
      this.knownFormats.set(camera, choice);
      for (const old of [...this.knownFormats.keys()].slice(0, Math.max(0, this.knownFormats.size - MAX_FORMATS)))
        this.knownFormats.delete(old);
      return Promise.resolve();
    }
    const dir = this.formatsDir, target = this.formatFile(camera);
    const pending = { value: choice };
    this.pendingFormats.set(camera, pending);
    return this.enqueue(async () => {
      await atomicWrite(target, JSON.stringify({ version: 1, device: this.device, camera, choice }));
      this.knownFormats.set(camera, choice);
      await prune(dir, target).catch(() => {});
    }, () => { if (this.pendingFormats.get(camera) === pending) this.pendingFormats.delete(camera); });
  }

  /** Assign each saved digest a permanent ordinal for this device and workspace.
   * Publishing an immutable entry with an exclusive link lets other bridge processes
   * contend for the next number without replacing an existing mapping. */
  async profileNumbers(digests: readonly string[]): Promise<Map<string, number>> {
    const dir = this.profilesDir;
    if (!dir) {
      for (const digest of digests) if (!this.memoryProfiles.has(digest))
        this.memoryProfiles.set(digest, this.memoryProfiles.size + 1);
      return new Map(this.memoryProfiles);
    }
    const load = async () => {
      const names = await readdir(dir).catch(error => { if (code(error) === 'ENOENT') return []; throw error; });
      const entries = names.filter(name => /^[1-9][0-9]*\.json$/.test(name));
      return Promise.all(entries.map(async name => [await readFile(join(dir, name), 'utf8'), Number(name.slice(0, -5))] as const));
    };
    let known = new Map(await load());
    let next = Math.max(0, ...known.values()) + 1;
    for (const digest of digests) while (!known.has(digest)) {
      try {
        await atomicWrite(join(dir, next + '.json'), digest, true);
        known.set(digest, next++);
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
        known = new Map(await load());
        next = Math.max(0, ...known.values()) + 1;
      }
    }
    return known;
  }

  /** Resolves when every queued write has settled. */
  flush() { return this.writes; }

  private enqueue(write: () => Promise<void>, settle: () => void): Promise<void> {
    const result = this.writes.then(write).finally(settle);
    this.writes = result.catch(() => {});
    return result;
  }

  private formatFile(camera: string) { return join(this.formatsDir!, `${hash(camera)}.json`); }

  /** Slots from disk; missing means unset, unreadable/corrupt keeps the last good value. */
  private readSlots(): PanelSlots | null {
    if (!this.file) return this.knownSlots;
    try {
      const parsed = stored.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (!parsed.success || parsed.data.device !== this.device) return this.knownSlots;
      return this.knownSlots = parsed.data.slots;
    } catch (error) {
      return code(error) === 'ENOENT' ? this.knownSlots = null : this.knownSlots;
    }
  }

  private readLegacy(): Stored | undefined {
    try {
      const parsed = stored.safeParse(JSON.parse(readFileSync(this.file!, 'utf8')));
      return parsed.success && parsed.data.device === this.device ? parsed.data : undefined;
    } catch { return undefined; }
  }
}

/** Private, durable, all-or-nothing replacement of `file`; transient Windows sharing errors are retried. */
export async function atomicWrite(file: string, content: string, exclusive = false) {
  await mkdir(join(file, '..'), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally { await handle.close(); }
    for (let attempt = 0; ; attempt++) {
      try {
        if (exclusive) await link(temporary, file);
        else await rename(temporary, file);
        return;
      } catch (error) {
        if (attempt >= RENAME_RETRIES.length || !RETRYABLE.has(code(error) ?? '')) throw error;
        await delay(RENAME_RETRIES[attempt]);
      }
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

/** Keeps the most recent MAX_FORMATS camera formats and drops abandoned temporaries. */
async function prune(dir: string, keep: string) {
  const now = Date.now(), entries: { file: string; mtime: number }[] = [];
  for (const name of await readdir(dir)) {
    const file = join(dir, name);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) continue;
    if (name.endsWith('.tmp')) {
      if (now - info.mtimeMs > STALE_TEMPORARY_MS) await rm(file, { force: true }).catch(() => {});
    } else if (/^[a-f0-9]{64}\.json$/.test(name) && file !== keep) entries.push({ file, mtime: info.mtimeMs });
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  for (const { file } of entries.slice(MAX_FORMATS - 1)) await rm(file, { force: true }).catch(() => {});
}
