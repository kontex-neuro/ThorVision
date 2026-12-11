import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CaptureSourceControl, FALLBACK_FORMAT_LABEL } from './capture-source.js';
import { ControlSession } from './control.js';
import type { PreviewHub } from './preview-hub.js';

const reviewInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('apply'), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.literal('stop'), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  z.object({ action: z.literal('preview') }).strict(),
]);
type Target = { camera: string; name: string; reviewId?: string; start?: { id: string; label: string }; effect: string };
type GroupReview = { id: string; action: 'apply' | 'stop' | 'preview'; digest?: string; analysis: string; targets: Target[]; expiresAt: number };

export const GROUP_HOLDER = 'legacy:group';

export function frameEnvelope(frame: NonNullable<ReturnType<PreviewHub['frame']>>,
  image: { width: number; height: number; jpeg: Uint8Array } = { width: frame.header.width, height: frame.header.height, jpeg: frame.jpeg }) {
  const bytes = Buffer.from(image.jpeg.buffer, image.jpeg.byteOffset, image.jpeg.byteLength);
  return { camera: frame.header.frame.camera, kind: frame.header.kind, width: image.width,
    height: image.height, source: frame.header.source ?? [frame.header.width, frame.header.height], jpeg: bytes.toString('base64'), receivedAt: frame.receivedAt, sequence: frame.header.frame.sequence };
}

export class CameraGroup {
  private pending?: GroupReview;
  private results: { camera: string; message: string }[] = [];
  private closed = false;

  constructor(private readonly control: ControlSession, private readonly capture: CaptureSourceControl,
    private readonly previews: PreviewHub) {}

  close() {
    this.closed = true;
    this.previews.release(GROUP_HOLDER);
  }
  /** A read-only snapshot: it never opens, renews or closes previews. */
  async status() {
    const s = await this.control.snapshot();
    const cameras = s.cameras.filter(c => c.discovered);
    return { cameras: cameras.map(c => ({ id: c.id, name: c.name, digest: c.state.active?.digest,
      analysis: c.state.active?.name, state: c.state.run?.state ?? (c.state.fault ? 'faulted' : 'idle'),
      fault: c.state.run?.fault?.message ?? c.state.fault?.message })),
      packages: s.packages.filter(p => p.ready).map(p => ({ digest: p.digest, name: p.manifest?.name ?? p.digest.slice(0, 12) })),
      limit: s.capabilities?.limits?.max_active_cameras ?? 1, results: this.results,
      discoveryError: s.cameraDiscoveryError };
  }
  /** The base64 JSON frame envelope of a currently fresh shared preview frame; no side effects. */
  frame(camera: string) {
    const f = this.previews.frame(camera);
    return f && frameEnvelope(f);
  }
  async review(input: unknown): Promise<GroupReview> {
    const req = reviewInput.parse(input), s = await this.control.snapshot();
    const cameras = s.cameras.filter(c => c.discovered);
    if (!cameras.length || cameras.length > 8) throw new Error('Connect one to eight cameras before reviewing the group.');
    const pkg = req.action === 'preview' ? undefined : s.packages.find(p => p.digest === req.digest);
    if (req.action === 'apply' && !pkg?.ready) throw new Error('Select a tested analysis.');
    const offscreen = s.cameras.filter(c => !c.discovered && ['running','starting'].includes(c.state.run?.state));
    if (req.action === 'apply' && cameras.length + offscreen.length > (s.capabilities?.limits?.max_active_cameras ?? 1))
      throw new Error('This group exceeds the device analysis limit of ' +
        (s.capabilities?.limits?.max_active_cameras ?? 1) +
        '. Ask the device administrator to check the AIO runtime capacity before running it.');
    const targets: Target[] = [];
    for (const c of cameras) {
      const target: Target = { camera: c.id, name: c.name, effect: '' };
      if (req.action === 'stop') {
        if (c.state.active?.digest !== req.digest) continue;
        target.reviewId = (await this.control.review({ action: 'stop', camera: c.id })).id;
        target.effect = 'Stop analysis';
      } else {
        const source = await this.capture.status(c.id);
        if (!source.current && source.state !== 'active') {
          if (source.state !== 'available') throw new Error(c.name + ': ' + source.message);
          const choice = source.choices.find(o => o.label === FALLBACK_FORMAT_LABEL) ?? source.choices[0];
          if (!choice) throw new Error('No capture formats for ' + c.name);
          target.start = { id: choice.id, label: choice.label };
        }
        if (req.action === 'apply' && !(c.state.active?.digest === req.digest && c.state.run?.state === 'running'
            && !Object.keys(c.state.active.config ?? {}).length)) {
          target.reviewId = (await this.control.review({ action: 'apply', camera: c.id, digest: req.digest })).id;
          target.effect = c.state.active ? 'Replace or restart analysis' : 'Start analysis';
        } else target.effect = req.action === 'preview' ? 'Show preview' : 'Keep running analysis';
      }
      targets.push(target);
    }
    if (!targets.length) throw new Error('The selected analysis is not active on any connected camera.');
    this.pending = { id: randomUUID(), action: req.action, digest: pkg?.digest, analysis: pkg?.manifest?.name ?? '',
      targets, expiresAt: Date.now() + 120000 };
    return this.pending;
  }
  async execute(id: unknown) {
    const review = this.pending;
    if (!review || id !== review.id || Date.now() >= review.expiresAt) throw new Error('Review the current group again.');
    this.pending = undefined;
    const s = await this.control.snapshot();
    const connected = new Set(s.cameras.filter(c => c.discovered).map(c => c.id));
    if (review.targets.some(t => !connected.has(t.camera)) || (review.action !== 'stop' && connected.size !== review.targets.length))
      throw new Error('The connected cameras changed. Review the group again.');
    if (review.action === 'apply' && !s.packages.some(p => p.ready && p.digest === review.digest))
      throw new Error('The analysis is no longer ready. Prepare and review it again.');
    for (const t of review.targets) {
      const camera = s.cameras.find(c => c.id === t.camera);
      if (review.action === 'apply' && !t.reviewId && (!camera || camera.state.active?.digest !== review.digest
          || camera.state.run?.state !== 'running' || Object.keys(camera.state.active.config ?? {}).length))
        throw new Error('A running analysis changed. Review the group again.');
    }
    this.results = [];
    for (const t of review.targets) {
      if (this.closed) break;
      try {
        if (t.start) await this.capture.start({ camera: t.camera, choice: t.start.id }, t.camera);
        if (t.reviewId) await this.control.execute(t.reviewId);
        this.results.push({ camera: t.camera, message: review.action === 'stop' ? 'Stopped' : review.action === 'preview' ? 'Capture available' : 'Analysis active' });
      } catch (error) {
        this.results.push({ camera: t.camera, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return this.results;
  }
}
