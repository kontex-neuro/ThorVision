import { CameraPreview, previewDefaults } from './camera-preview.js';

export const hubDefaults = { holdMs: 15000 };
export type HubClock = { now: () => number };

type Lease = { expiresAt: number };

/**
 * One upstream CameraPreview per distinct camera, shared by every holder in a workbench
 * (legacy single view, legacy group grid and each panel viewer). Holders renew a
 * camera-specific lease only by requesting frames; a camera's socket, watchdog and retry
 * timers are torn down as soon as its final lease is released or expires.
 * Reading frames or preview state never opens or renews anything.
 */
export class PreviewHub {
  private readonly previews = new Map<string, CameraPreview>();
  /** camera -> holder -> lease */
  private readonly leases = new Map<string, Map<string, Lease>>();
  private sweepTimer?: ReturnType<typeof setTimeout>;
  private sweepAt = Infinity;
  private closed = false;
  private readonly now: () => number;

  constructor(private readonly baseUrl: string, private readonly timing?: Partial<typeof previewDefaults>,
    clock?: Partial<HubClock>) {
    this.now = clock?.now ?? Date.now;
    // Validate timings up front, as the per-camera previews will.
    new CameraPreview(baseUrl, timing).close();
  }

  /** Opens (or keeps) the upstream for `camera` and renews `holder`'s lease on it. */
  acquire(holder: string, camera: string, ttlMs: number) {
    if (this.closed || !camera || !(ttlMs > 0)) return;
    let holders = this.leases.get(camera);
    if (!holders) { holders = new Map(); this.leases.set(camera, holders); }
    holders.set(holder, { expiresAt: this.now() + ttlMs });
    let preview = this.previews.get(camera);
    if (!preview) { preview = new CameraPreview(this.baseUrl, this.timing); this.previews.set(camera, preview); }
    // A no-op while a socket is open or a backoff retry is queued.
    preview.ensurePreview(camera);
    this.schedule();
  }

  /** Releases `holder`'s lease on one camera, or on every camera when omitted. */
  release(holder: string, camera?: string) {
    for (const id of camera === undefined ? [...this.leases.keys()] : [camera]) {
      const holders = this.leases.get(id);
      if (!holders?.delete(holder)) continue;
      if (!holders.size) this.drop(id);
    }
    this.schedule();
  }

  /** Releases every lease of `holder` except on `keep`. */
  releaseExcept(holder: string, keep: ReadonlySet<string>) {
    for (const id of this.held(holder)) if (!keep.has(id)) this.release(holder, id);
  }

  held(holder: string): string[] {
    return [...this.leases].filter(([, holders]) => holders.has(holder)).map(([id]) => id);
  }

  holders(camera: string): string[] { return [...this.leases.get(camera)?.keys() ?? []]; }
  get upstreamCount() { return this.previews.size; }
  upstreamCameras() { return [...this.previews.keys()]; }

  /** Side-effect free: the existing preview for `camera`, if any holder keeps it open. */
  peek(camera: string): CameraPreview | undefined { return camera ? this.previews.get(camera) : undefined; }
  frame(camera: string) { return this.peek(camera)?.freshFrame(); }

  /** Restarted capture: discard the shared stream state so stale frames are never served. */
  reset(camera: string) {
    const preview = this.previews.get(camera);
    if (!preview) return;
    preview.resetPreview(camera);
    preview.ensurePreview(camera);
  }

  /** Expires leases whose holder stopped requesting frames; returns cameras that were closed. */
  sweep(): string[] {
    const now = this.now(), closed: string[] = [];
    for (const [camera, holders] of [...this.leases]) {
      for (const [holder, lease] of [...holders]) if (lease.expiresAt <= now) holders.delete(holder);
      if (!holders.size) { this.drop(camera); closed.push(camera); }
    }
    this.schedule();
    return closed;
  }

  close() {
    this.closed = true;
    for (const camera of [...this.previews.keys()]) this.drop(camera);
    this.leases.clear();
    clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
    this.sweepAt = Infinity;
  }

  private drop(camera: string) {
    this.leases.delete(camera);
    const preview = this.previews.get(camera);
    this.previews.delete(camera);
    preview?.close();
  }

  private schedule() {
    let next = Infinity;
    for (const holders of this.leases.values()) for (const lease of holders.values()) next = Math.min(next, lease.expiresAt);
    if (next === this.sweepAt && this.sweepTimer) return;
    clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
    this.sweepAt = next;
    if (this.closed || next === Infinity) return;
    this.sweepTimer = setTimeout(() => { this.sweepTimer = undefined; this.sweepAt = Infinity; this.sweep(); },
      Math.max(0, next - this.now()) + 1);
    this.sweepTimer.unref();
  }
}
