// Device operations through the ThorVision Desktop gateway (gateway.ts). Paths keep the device's
// shape under the gateway: /framelab/v1/..., /cameras, /version, /digital-io.
import { Gateway, GatewayError, type ProposalOutcome } from './gateway.js';
import { PreparationProxy } from './preparation-proxy.js';
import { digitalIOStatus, unsupportedDigitalIO, type DigitalIOStatus } from './digital-io-schema.js';
import { regionGeometry, type CameraRegion } from './camera-region.js';

/** Kept under its old name for callers; one error class for every gateway failure. */
export { GatewayError as DeviceError } from './gateway.js';

const FRAMELAB = '/framelab/v1';
const camera = (id: string) => encodeURIComponent(id);

export interface DesktopFrame { camera: string; jpeg: Buffer; width: number | null; height: number | null; receivedAt: number }

export class DeviceClient {
  constructor(readonly gateway = new Gateway(), private readonly timeoutMs = 15000) {}

  json(method: string, path: string, body?: Buffer | string, timeoutMs = this.timeoutMs,
    headers: Record<string, string> = {}): Promise<any> {
    return this.gateway.json(method, path, { body, timeoutMs, headers });
  }

  capabilities() {
    return this.json('GET', `${FRAMELAB}/capabilities`);
  }

  version(): Promise<unknown> {
    return this.json('GET', '/version');
  }

  async digitalIO(): Promise<DigitalIOStatus> {
    try {
      return digitalIOStatus.parse(await this.json('GET', '/digital-io'));
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'device_error' && error.status === 404) return unsupportedDigitalIO();
      throw error;
    }
  }

  /** One write. Never retried here; the gateway never retries it either. */
  async writeDigitalOutputs(body: { request_id: string; publisher_instance: string; expected_revision: string; mask: number; values: number }): Promise<unknown> {
    try {
      return await this.json('PUT', '/digital-io/outputs', JSON.stringify(body), 5000);
    } catch (error) {
      if (error instanceof GatewayError && error.code === 'desktop_unreachable')
        throw new GatewayError(504, 'Digital I/O write transport failed; completion is uncertain. Do not resend automatically.', 'device_unreachable');
      throw error;
    }
  }

  state() {
    return this.json('GET', `${FRAMELAB}/state`);
  }

  upload(archive: Buffer) {
    return this.gateway.json('POST', `${FRAMELAB}/packages`, { body: archive, contentType: 'application/octet-stream', timeoutMs: 60000 });
  }

  packages() {
    return this.json('GET', `${FRAMELAB}/packages`);
  }

  async cameras(): Promise<any[]> {
    const result = await this.json('GET', '/cameras').catch(error => {
      if (error instanceof GatewayError && error.code === 'device_error' && error.status === 404 && error.detail === 'No camera found') return [];
      throw error;
    });
    if (!Array.isArray(result)) throw new GatewayError(502, 'device camera catalog is not an array', 'invalid_response');
    return result;
  }

  /** Run or switch an analysis: a proposal the user confirms in ThorVision Desktop. */
  apply(id: string, digest: string, config: Record<string, unknown>, revision: number, key: string, signal?: AbortSignal): Promise<ProposalOutcome> {
    return this.gateway.propose('PUT', `${FRAMELAB}/cameras/${camera(id)}/extension`,
      { body: JSON.stringify({ digest, config, revision }), headers: { 'Idempotency-Key': key } }, signal);
  }

  /** Stop an analysis: a proposal the user confirms in ThorVision Desktop. */
  stop(id: string, revision: number, signal?: AbortSignal): Promise<ProposalOutcome> {
    return this.gateway.propose('DELETE', `${FRAMELAB}/cameras/${camera(id)}/extension?revision=${revision}`, {}, signal);
  }

  cleanupPlan(packages: string[], includeUnusedCache: boolean) {
    return this.json('POST', `${FRAMELAB}/cleanup/plan`, JSON.stringify({ packages, include_unused_cache: includeUnusedCache }));
  }

  /** Delete analyses: a proposal the user confirms in ThorVision Desktop. */
  cleanupExecute(id: string, signal?: AbortSignal): Promise<ProposalOutcome> {
    return this.gateway.propose('POST', `${FRAMELAB}/cleanup/execute`, { body: JSON.stringify({ id }) }, signal);
  }

  /** Starts a prepare/test job and waits for its report. */
  async job(kind: 'prepare' | 'test', digest: string, timeoutMs = 300000, body?: unknown,
    progress: (message: string) => void = () => {}, signal?: AbortSignal): Promise<any> {
    const job = await this.json('POST', `${FRAMELAB}/packages/${digest}/${kind}`, body ? JSON.stringify(body) : undefined);
    const proxy = job.proxy_token ? new PreparationProxy(
      this.gateway.openWebSocket(`${FRAMELAB}/jobs/${job.id}/proxy`, { token: String(job.proxy_token) }), progress, signal) : undefined;
    const deadline = Date.now() + timeoutMs;
    let current = job;
    try {
      await proxy?.connected();
      while (current.state === 'running') {
        signal?.throwIfAborted();
        proxy?.check();
        if (Date.now() > deadline) throw new GatewayError(0, `${kind} job ${job.id} did not finish within ${timeoutMs / 1000} s`, 'timeout');
        await new Promise((resolve) => setTimeout(resolve, 500));
        current = await this.json('GET', `${FRAMELAB}/jobs/${job.id}`);
        if (current.stage || current.progress) progress(String(current.stage || current.progress));
      }
      return current;
    } finally {
      proxy?.close();
    }
  }

  /** Area drawn for this camera in ThorVision Desktop, or null. */
  async region(id: string): Promise<CameraRegion | null> {
    const value = await this.json('GET', `/desktop/v1/cameras/${camera(id)}/region`);
    if (value?.region === null || value?.region === undefined) return null;
    const parsed = regionGeometry.safeParse(value.region);
    if (!parsed.success) throw new GatewayError(502, 'ThorVision Desktop returned an area that is not valid: '
      + parsed.error.issues.map(issue => issue.message).join('; '), 'invalid_response');
    return parsed.data;
  }

  /** One JPEG of what Desktop currently shows for this camera. No capture is started. */
  async frame(id: string): Promise<DesktopFrame> {
    const response = await this.gateway.bytes('GET', `/desktop/v1/cameras/${camera(id)}/frame`, { timeoutMs: 10000 });
    const size = jpegSize(response.body);
    return { camera: id, jpeg: response.body, width: size?.width ?? null, height: size?.height ?? null, receivedAt: Date.now() };
  }

  /** Desktop version, connection and device, from Desktop itself. */
  desktopStatus(): Promise<any> {
    return this.json('GET', '/desktop/v1/status');
  }

  /** Brings up the FrameLab view in ThorVision Desktop. */
  focus(id?: string): Promise<unknown> {
    return this.json('POST', '/desktop/v1/focus', JSON.stringify(id ? { camera: id } : {}));
  }

  /** One processed-preview message (TVP1 header + JPEG) for a camera, if analytics is running there. */
  async previewFrame(id: string, timeoutMs = 4000): Promise<{ header: any; jpeg: Buffer } | null> {
    const socket = this.gateway.openWebSocket(`${FRAMELAB}/cameras/${camera(id)}/preview`);
    return await new Promise((resolve) => {
      socket.binaryType = 'arraybuffer';
      const timer = setTimeout(() => {
        socket.close();
        resolve(null);
      }, timeoutMs);
      socket.onmessage = (event) => {
        if (typeof event.data === 'string') return;
        const data = Buffer.from(event.data as ArrayBuffer);
        clearTimeout(timer);
        socket.close();
        if (data.subarray(0, 4).toString() !== 'TVP1') return resolve(null);
        const size = data.readUInt32LE(4);
        try { resolve({ header: JSON.parse(data.subarray(8, 8 + size).toString()), jpeg: data.subarray(8 + size) }); }
        catch { resolve(null); }
      };
      socket.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
    });
  }
}

/** Width and height from a JPEG's start-of-frame marker; null when not found. */
export function jpegSize(data: Buffer): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { offset += 2; continue; }
    const length = data.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: data.readUInt16BE(offset + 5), width: data.readUInt16BE(offset + 7) };
    offset += 2 + length;
  }
  return null;
}
