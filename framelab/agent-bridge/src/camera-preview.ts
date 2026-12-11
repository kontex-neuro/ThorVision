import { z } from 'zod';
import type { PreviewRecovery } from './recovery.js';

const previewIdentity = z.object({
  camera: z.string(),
  frame: z.object({ camera: z.string(), epoch: z.string(), sequence: z.string().regex(/^\d+$/) }),
  width: z.number().int().positive(), height: z.number().int().positive(),
  source: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
}).passthrough();
const previewHeader = z.union([
  previewIdentity.extend({ kind: z.enum(['raw', 'processed']) }),
  previewIdentity.extend({ kind: z.undefined().optional(), run_id: z.string().regex(/\S/), result_seq: z.string().regex(/^\d+$/) })
    .transform(header => ({ ...header, kind: 'processed' as const })),
]);
type PreviewFrame = { jpeg: Buffer; header: z.infer<typeof previewHeader>; receivedAt: number; observedAt: number };
export const previewDefaults = { initialTimeoutMs: 10000, stallTimeoutMs: 5000, freshMs: 4000,
  retryInitialMs: 2000, retryMaxMs: 10000 };

export class CameraPreview {
  private stream?: WebSocket;
  private streamCamera = '';
  private frame?: PreviewFrame;
  private retry?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  private streamGeneration = 0;
  private failures = 0;
  retryAt: number | null = null;
  lastFrameAt: number | null = null;
  private lastFrameReference?: { epoch: string; sequence: bigint };
  previewState: PreviewRecovery['state'] = 'idle';
  private readonly previewTiming: typeof previewDefaults;
  private closed = false;

  constructor(private readonly baseUrl: string, timing?: Partial<typeof previewDefaults>) {
    this.previewTiming = { ...previewDefaults, ...timing };
    if (Object.values(this.previewTiming).some(value => !Number.isFinite(value) || value <= 0)
      || this.previewTiming.retryInitialMs > this.previewTiming.retryMaxMs)
      throw new Error('Preview timeouts must be positive and retry bounds ordered.');
  }

  close() { this.closed = true; this.resetPreview(''); }

  private retireStream() {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    const socket = this.stream;
    this.stream = undefined;
    if (socket) { try { socket.close(); } catch { /* A failed connection is already retired. */ } }
  }

  resetPreview(camera: string) {
    this.streamGeneration++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    this.retryAt = null;
    this.retireStream();
    this.streamCamera = camera;
    this.frame = undefined;
    this.lastFrameReference = undefined;
    this.lastFrameAt = null;
    this.failures = 0;
    this.previewState = camera && !this.closed ? 'connecting' : 'idle';
  }

  freshFrame(): PreviewFrame | undefined {
    return this.frame && performance.now() - this.frame.observedAt < this.previewTiming.freshMs ? this.frame : undefined;
  }

  ensurePreview(camera: string) {
    if (camera !== this.streamCamera) this.resetPreview(camera);
    if (!camera || this.closed || this.stream || this.retry) return;
    const generation = this.streamGeneration;
    const socket = new WebSocket(`${this.baseUrl.replace(/^http/, 'ws')}/v1/cameras/${encodeURIComponent(camera)}/preview`);
    this.stream = socket;
    socket.binaryType = 'arraybuffer';
    const ownsStream = () => this.stream === socket && this.streamGeneration === generation && !this.closed;
    const retry = () => {
      if (!ownsStream()) return;
      this.retireStream();
      this.frame = undefined;
      this.previewState = 'reconnecting';
      const delay = Math.min(this.previewTiming.retryMaxMs, this.previewTiming.retryInitialMs * 2 ** Math.min(this.failures++, 10));
      this.retryAt = Date.now() + delay;
      this.retry = setTimeout(() => {
        if (this.streamGeneration !== generation || this.closed || this.streamCamera !== camera) return;
        this.retry = undefined;
        this.retryAt = null;
        this.ensurePreview(camera);
      }, delay);
      this.retry.unref();
    };
    const armWatchdog = (delay: number) => {
      if (this.watchdog) clearTimeout(this.watchdog);
      this.watchdog = setTimeout(retry, delay);
      this.watchdog.unref();
    };
    armWatchdog(this.previewTiming.initialTimeoutMs);
    socket.onmessage = (event) => {
      if (!ownsStream() || !(event.data instanceof ArrayBuffer)) return;
      try {
        const bytes = Buffer.from(event.data);
        if (bytes.length < 8 || bytes.length > 8 * 1024 * 1024 || bytes.subarray(0, 4).toString() !== 'TVP1') return;
        const size = bytes.readUInt32LE(4);
        if (size > 65536 || 8 + size >= bytes.length) return;
        const header = previewHeader.safeParse(JSON.parse(bytes.subarray(8, 8 + size).toString()));
        if (!header.success || header.data.camera !== camera || header.data.frame.camera !== camera) return;
        const jpeg = bytes.subarray(8 + size);
        if (jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) return;
        const sequence = BigInt(header.data.frame.sequence);
        if (this.lastFrameReference?.epoch === header.data.frame.epoch && sequence <= this.lastFrameReference.sequence) return;
        this.lastFrameReference = { epoch: header.data.frame.epoch, sequence };
        this.frame = { header: header.data, jpeg, receivedAt: Date.now(), observedAt: performance.now() };
        this.lastFrameAt = this.frame.receivedAt;
        this.previewState = 'live';
        this.failures = 0;
        armWatchdog(this.previewTiming.stallTimeoutMs);
      } catch { /* An invalid frame is not displayed. */ }
    };
    socket.onerror = retry;
    socket.onclose = retry;
  }

}
