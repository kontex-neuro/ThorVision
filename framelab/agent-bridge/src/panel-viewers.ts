import { z } from 'zod';
import type { PreviewHub } from './preview-hub.js';

export const VIEWER_PREFIX = 'panel:';
const viewerId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'viewer must be a safe client identifier');
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const stableId = z.string().min(1).max(1024);
const slotsSchema = z.tuple([stableId.nullable(), stableId.nullable()])
  .refine(([a, b]) => a === null || a !== b, 'slots must name distinct cameras');
export const panelSlotsRequest = z.object({ slots: slotsSchema });
export const panelFramesRequest = z.object({ viewer: viewerId, seq, slots: slotsSchema, visible: z.array(stableId).max(2),
  nativeThumbnail: z.boolean().optional() })
  .refine(r => new Set(r.visible).size === r.visible.length && r.visible.every(id => r.slots.includes(id)),
    'visible must be a subset of the selected slots');
export const panelReleaseRequest = z.object({ viewer: viewerId, seq });
export type PanelFramesRequest = z.infer<typeof panelFramesRequest>;

/** `expiresAt` is the demand deadline of the newest accepted request: set when its seq is accepted. */
type Viewer = { seq: number; expiresAt: number };

/**
 * Panel viewers and their strictly monotonic request sequence. A request whose seq is not newer
 * than the viewer's last request, release or expiry is stale: it gets no frames and takes no holds.
 * Tombstones of released/expired viewers are bounded.
 */
export class PanelViewers {
  private readonly viewers = new Map<string, Viewer>();
  private readonly tombstones = new Map<string, number>();

  constructor(private readonly hub: PreviewHub, private readonly holdMs: number, private readonly now: () => number,
    private readonly limits = { viewers: 32, tombstones: 1024 }) {}

  /** Synchronously claims `seq` for the viewer; returns false for a stale or replayed request. */
  begin(viewer: string, sequence: number): boolean {
    this.sweep();
    const tomb = this.tombstones.get(viewer);
    if (tomb !== undefined && sequence <= tomb) return false;
    const current = this.viewers.get(viewer);
    if (current) {
      if (sequence <= current.seq) return false;
      current.seq = sequence;
      current.expiresAt = this.now() + this.holdMs;
      return true;
    }
    if (this.viewers.size >= this.limits.viewers) throw new Error('Too many open camera panels. Close one and try again.');
    this.tombstones.delete(viewer);
    this.viewers.set(viewer, { seq: sequence, expiresAt: this.now() + this.holdMs });
    return true;
  }

  /**
   * True while `seq` is still the viewer's newest request, it was not released meanwhile and its
   * demand has not expired (a request may complete long after the viewer stopped polling).
   */
  current(viewer: string, sequence: number) { return this.live(viewer, sequence) !== undefined; }

  /**
   * Applies a current request's demand: releases holds on cameras that left its slots (or the
   * catalog) before opening newly visible ones. Hidden but retained cameras are not renewed and
   * expire on their own. Returns the cameras that may be served.
   */
  apply(request: PanelFramesRequest, known: ReadonlySet<string>): Set<string> {
    const viewer = this.live(request.viewer, request.seq);
    if (!viewer) return new Set();
    const holder = VIEWER_PREFIX + request.viewer;
    const selected = new Set(request.slots.filter((id): id is string => id !== null && known.has(id)));
    this.hub.releaseExcept(holder, selected);
    const visible = new Set(request.visible.filter(id => selected.has(id)));
    // Holds last until the request's own deadline: time spent awaiting the catalog never extends demand.
    const ttl = viewer.expiresAt - this.now();
    for (const camera of visible) this.hub.acquire(holder, camera, ttl);
    return visible;
  }

  /** Immediate release; a release older than the viewer's newest request is ignored. */
  release(viewer: string, sequence: number): boolean {
    const current = this.viewers.get(viewer);
    if (current && sequence <= current.seq) return false;
    if (!current && (this.tombstones.get(viewer) ?? -1) >= sequence) return false;
    this.retire(viewer, sequence);
    return true;
  }

  sweep() {
    const now = this.now();
    for (const [id, viewer] of [...this.viewers]) if (viewer.expiresAt <= now) this.retire(id, viewer.seq);
  }

  get size() { return this.viewers.size; }
  get tombstoneCount() { return this.tombstones.size; }

  close() {
    for (const id of this.viewers.keys()) this.hub.release(VIEWER_PREFIX + id);
    this.viewers.clear();
    this.tombstones.clear();
  }

  /** The viewer if `seq` is its newest, unexpired request; an expired viewer is retired here. */
  private live(viewer: string, sequence: number): Viewer | undefined {
    const current = this.viewers.get(viewer);
    if (!current || current.seq !== sequence) return undefined;
    if (current.expiresAt <= this.now()) { this.retire(viewer, current.seq); return undefined; }
    return current;
  }

  private retire(viewer: string, sequence: number) {
    this.hub.release(VIEWER_PREFIX + viewer);
    this.viewers.delete(viewer);
    this.tombstones.delete(viewer);
    this.tombstones.set(viewer, sequence);
    while (this.tombstones.size > this.limits.tombstones) this.tombstones.delete(this.tombstones.keys().next().value!);
  }
}

/** Discovered stable camera identities, refreshed at most once per `maxAgeMs` (single flight). */
export class CameraCatalog {
  private ids?: Set<string>;
  private at = -Infinity;
  private inflight?: Promise<Set<string> | undefined>;
  /** Bumped by every note(); a load started before a newer note() must not overwrite it. */
  private generation = 0;

  constructor(private readonly load: () => Promise<unknown[]>, private readonly maxAgeMs: number,
    private readonly now: () => number) {}

  note(ids: Iterable<string>) { this.ids = new Set(ids); this.at = this.now(); this.generation++; }

  /** Known identities, or undefined while discovery is failing and no recent catalog exists. */
  known(): Promise<Set<string> | undefined> {
    if (this.ids && this.now() - this.at < this.maxAgeMs) return Promise.resolve(this.ids);
    const started = this.generation;
    this.inflight ??= this.load().then(rows => {
      if (this.generation !== started && this.ids) return this.ids;
      const ids = new Set(rows.flatMap(row => {
        const id = (row as { stable_id?: unknown } | null)?.stable_id;
        return typeof id === 'string' && id ? [id] : [];
      }));
      this.note(ids);
      return ids;
    }, () => this.ids && this.now() - this.at < this.maxAgeMs * 5 ? this.ids : undefined)
      .finally(() => { this.inflight = undefined; });
    return this.inflight;
  }
}
