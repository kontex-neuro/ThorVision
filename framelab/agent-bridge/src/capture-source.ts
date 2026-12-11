import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DeviceClient } from './device.js';

const capability = z.object({
  media_type: z.enum(['image/jpeg', 'video/x-h265', 'video/x-raw']),
  format: z.string().regex(/^[A-Za-z0-9_]*$/), width: z.number().int().positive(),
  height: z.number().int().positive(), framerate: z.string().regex(/^[1-9]\d*\/[1-9]\d*$/),
});
const cameraSchema = z.object({ id: z.number().int().nonnegative(), stable_id: z.string().min(1),
  name: z.string(), caps: z.array(z.unknown()), srt_port: z.number().int().min(1024).max(65535).nullable(),
  active_profile: z.record(z.string(), z.unknown()).nullable(), recording_enabled: z.boolean().optional() });
const activeProfile = z.object({ codec: z.enum(['jpeg', 'h265']), width: z.number().int().positive(),
  height: z.number().int().positive(), fps_n: z.number().int().positive(), fps_d: z.number().int().positive() });
const catalogSchema = z.array(z.unknown());
const identitySchema = z.object({ product_id: z.string(), features: z.array(z.string()).default([]) });
export const IDLE_START_FEATURE = 'camera_source_start_if_idle_v1';
export const FALLBACK_FORMAT_LABEL = '640 × 480 · 30 FPS · JPEG';
const startRequest = z.object({ camera: z.string().min(1), choice: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const restartRequest = startRequest.extend({ previous: z.string().regex(/^[a-f0-9]{64}$/) });
type Cap = z.infer<typeof capability>;
export type CaptureSource = { state: 'available' | 'active' | 'unavailable' | 'waiting' | 'fault' | 'live';
  message: string; choices: ReturnType<typeof formatChoice>[]; current?: { revision: string; label: string; size: string; width?: number; height?: number };
  /** The device's recording_enabled flag, when it reports one. */
  recording?: boolean };
type CameraRow = z.infer<typeof cameraSchema>;
const choiceId = (cap: Cap) => createHash('sha256').update(JSON.stringify(cap)).digest('hex');
function formatChoice([id, cap]: [string, Cap]) {
  const [n, d] = cap.framerate.split('/').map(Number);
  const size = `${cap.width} × ${cap.height}`;
  const codec = cap.media_type === 'video/x-h265' ? 'H.265' : cap.media_type === 'image/jpeg' ? 'JPEG' : cap.format;
  const mode = `${+(n / d).toFixed(3)} FPS · ${codec}`;
  return { id, size, mode, label: `${size} · ${mode}` };
}
function currentFormat(camera: z.infer<typeof cameraSchema>) {
  const parsed = activeProfile.safeParse(camera.active_profile);
  if (!parsed.success || !camera.srt_port) return;
  const p = parsed.data, size = `${p.width} × ${p.height}`;
  const revision = createHash('sha256').update(JSON.stringify([camera.stable_id, camera.srt_port, p])).digest('hex');
  return { revision, size, width: p.width, height: p.height, label: `${size} · ${+(p.fps_n / p.fps_d).toFixed(3)} FPS · ${p.codec === 'jpeg' ? 'JPEG' : 'H.265'}` };
}

/** Read-only discovery never starts capture, changes its profile or claims analysis ownership. */
export class CaptureSourceControl {
  constructor(private readonly device: DeviceClient) {}

  private async catalog() {
    const rows = catalogSchema.parse(await this.device.cameras());
    return rows.flatMap(row => { const parsed = cameraSchema.safeParse(row); return parsed.success ? [parsed.data] : []; });
  }

  private static choicesOf(selected: CameraRow) {
    const caps = selected.caps.flatMap(value => { const parsed = capability.safeParse(value); return parsed.success ? [parsed.data] : []; });
    return [...new Map(caps.map(cap => [choiceId(cap), cap])).entries()];
  }

  private async discover(camera: string) {
    const cameras = await this.catalog();
    const selected = cameras.find(row => row.stable_id === camera);
    if (!selected) throw new Error('The selected camera is no longer detected with the same stable identity.');
    return { selected, cameras, choices: CaptureSourceControl.choicesOf(selected) };
  }

  /** `attachActive` reports an already-running stream the device will not let us reconfigure (NVR,
   * older firmware) as active, so panels can attach to it; legacy status keeps reporting it unavailable. */
  private async evaluate(selected: CameraRow, identity: () => Promise<unknown>, attachActive = false): Promise<CaptureSource> {
    const choices = CaptureSourceControl.choicesOf(selected);
    const recording = typeof selected.recording_enabled === 'boolean' ? { recording: selected.recording_enabled } : {};
    const current = currentFormat(selected);
    const active = selected.active_profile && selected.srt_port;
    const attach = !!active && attachActive;
    if (active && (!current || selected.recording_enabled !== false))
      return { state: 'active', current, message: selected.recording_enabled ? 'Recording is enabled for this camera.' : 'Camera format is managed by the device.', choices: [], ...recording };
    const device = identitySchema.safeParse(await identity());
    if (!device.success || device.data.product_id !== 'aio')
      return attach ? { state: 'active', current, ...recording, choices: [], message: 'Camera format is managed by the device.' }
        : { state: 'unavailable', message: 'Start this camera through its device camera controls.', choices: [], ...recording };
    if (!device.data.features.includes(IDLE_START_FEATURE))
      return { ...(attach ? { state: 'active' as const, current } : { state: 'unavailable' as const }), ...recording, choices: [],
        message: 'This device needs safe camera preview start support. Existing active capture settings are retained.' };
    if (active) return { state: 'active', current, message: 'Camera capture is active.', choices: choices.map(formatChoice), ...recording };
    return { state: choices.length ? 'available' : 'unavailable', ...recording,
      message: choices.length ? 'Choose a camera format, then start preview. Analysis stays unchanged.' : 'No supported camera capture format was reported.',
      choices: choices.map(formatChoice) };
  }

  async status(camera: string, attachActive = false): Promise<CaptureSource> {
    if (!camera) return { state: 'unavailable', message: 'Select a detected camera.', choices: [] };
    try {
      const { selected } = await this.discover(camera);
      return await this.evaluate(selected, () => this.device.captureApi('GET', '/version'), attachActive);
    } catch (error) { return { state: 'fault', message: error instanceof Error ? error.message : String(error), choices: [] }; }
  }

  /** Read-only status of every discovered camera from one catalog read and at most one identity read.
   * Throws when discovery itself fails, so callers can report it and retry. */
  async statusAll(): Promise<{ id: string; name: string; capture: CaptureSource }[]> {
    const cameras = await this.catalog();
    let identity: Promise<unknown> | undefined;
    const readIdentity = () => identity ??= this.device.captureApi('GET', '/version').catch(() => undefined);
    const seen = new Set<string>(), result: { id: string; name: string; capture: CaptureSource }[] = [];
    for (const row of cameras) {
      if (seen.has(row.stable_id)) continue;
      seen.add(row.stable_id);
      let capture: CaptureSource;
      try { capture = await this.evaluate(row, readIdentity, true); }
      catch (error) { capture = { state: 'fault', message: error instanceof Error ? error.message : String(error), choices: [] }; }
      result.push({ id: row.stable_id, name: row.name || row.stable_id, capture });
    }
    return result;
  }

  async start(input: unknown, selectedCamera: string, action: 'start' | 'restart' = 'start'): Promise<void> {
    const request = action === 'restart' ? restartRequest.parse(input) : startRequest.parse(input);
    if (request.camera !== selectedCamera) throw new Error('Camera selection changed. Review the current camera first.');
    const { selected, cameras, choices } = await this.discover(request.camera);
    if ('previous' in request) {
      if (currentFormat(selected)?.revision !== request.previous) throw new Error('The capture format changed. Select the format again.');
      if (selected.recording_enabled !== false) throw new Error('Camera capture is managed by the recorder.');
    } else if (selected.active_profile && selected.srt_port) return;
    const identity = identitySchema.parse(await this.device.captureApi('GET', '/version'));
    if (identity.product_id !== 'aio') throw new Error('Direct preview capture start is available only on an identified AIO device.');
    if (!identity.features.includes(IDLE_START_FEATURE)) throw new Error('The device does not support safe idle-only camera capture start.');
    const cap = choices.find(([id]) => id === request.choice)?.[1];
    if (!cap) throw new Error('This camera format changed. Choose a currently reported format.');
    const used = new Set(cameras.map(camera => camera.srt_port));
    let port = selected.srt_port ?? 5000;
    if (!selected.srt_port) while (used.has(port) && port <= 65535) port++;
    if (port > 65535) throw new Error('No free SRT port is available.');
    await this.device.captureApi('POST', cap.media_type === 'video/x-h265' ? '/h265' : '/jpeg',
      { id: selected.id, name: selected.name, stable_id: selected.stable_id, only_if_idle: action === 'start',
        capability: `${cap.media_type}${cap.format ? `,format=${cap.format}` : ''},width=${cap.width},height=${cap.height},framerate=${cap.framerate}`, port });
  }
}
