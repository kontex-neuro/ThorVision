import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { PreviewHub } from './preview-hub.js';

type PreviewFrame = NonNullable<ReturnType<PreviewHub['frame']>>;
type Thumbnail = { width: number; height: number; jpeg: Uint8Array };

// A native Svg source, including the wrapping XML, must fit in 131,072 characters.
// 94 KiB leaves more than 2,700 characters after base64 encoding.
export const nativeJpegLimit = 94 * 1024;
const workerKind = 'framelab-jpeg-thumbnail';
const jobTimeoutMs = 4000;

async function resize(source: Uint8Array): Promise<Thumbnail> {
  const jpeg = (await import('jpeg-js')).default;
  const image = jpeg.decode(source, { useTArray: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 192 });
  let scale = Math.min(1, 640 / image.width, 480 / image.height);
  for (;;) {
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const row = Math.floor((y + 0.5) * image.height / height) * image.width;
      for (let x = 0; x < width; x++) {
        const src = (row + Math.floor((x + 0.5) * image.width / width)) * 4;
        const dst = (y * width + x) * 4;
        data[dst] = image.data[src];
        data[dst + 1] = image.data[src + 1];
        data[dst + 2] = image.data[src + 2];
        data[dst + 3] = 255;
      }
    }
    const result = jpeg.encode({ width, height, data }, 68);
    if (result.data.byteLength <= nativeJpegLimit) return { width, height, jpeg: result.data };
    scale *= 0.65;
  }
}

if (parentPort && workerData?.kind === workerKind && workerData.bytes instanceof Uint8Array) {
  try { parentPort.postMessage(await resize(workerData.bytes)); }
  catch { parentPort.postMessage(null); }
}

/** Share conversions of the same captured frame across native viewers. The original stays in the hub. */
export class NativeThumbnails {
  private readonly cache = new WeakMap<Buffer, Promise<Thumbnail | null>>();
  private readonly workers = new Set<Worker>();
  private closed = false;

  async image(frame: PreviewFrame): Promise<Thumbnail | null> {
    if (this.closed) return null;
    if (frame.jpeg.byteLength <= nativeJpegLimit) {
      return { width: frame.header.width, height: frame.header.height, jpeg: frame.jpeg };
    }
    const cached = this.cache.get(frame.jpeg);
    if (cached) return cached;
    // Two camera tiles can make progress concurrently. Drop excess frames rather than building a backlog.
    if (this.workers.size >= 2) return null;
    let worker: Worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: { kind: workerKind, bytes: frame.jpeg },
        execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 256 } });
    } catch { return null; }
    this.workers.add(worker);
    const result = new Promise<Thumbnail | null>(resolve => {
      const timer = setTimeout(() => { void worker.terminate(); }, jobTimeoutMs);
      timer.unref();
      worker.once('message', (thumbnail: Thumbnail | null) => resolve(thumbnail));
      worker.once('error', () => resolve(null));
      worker.once('exit', () => {
        clearTimeout(timer);
        this.workers.delete(worker);
        resolve(null);
      });
    });
    this.cache.set(frame.jpeg, result);
    return result;
  }

  close() {
    this.closed = true;
    for (const worker of this.workers) void worker.terminate();
  }
}
