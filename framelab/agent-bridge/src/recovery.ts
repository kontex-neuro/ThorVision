import { z } from 'zod';
import type { ControlSnapshot } from './control.js';

const faultSchema = z.record(z.string(), z.unknown());
const activationSchema = z.object({
  active: z.object({ digest: z.string(), config: z.record(z.string(), z.unknown()).optional() }).nullish(),
  run: z.object({ state: z.string().optional(), fault: faultSchema.nullish() }).nullish(),
  fault: faultSchema.nullish(),
});

export interface PreviewRecovery {
  state: 'idle' | 'connecting' | 'live' | 'reconnecting';
  kind: 'raw' | 'processed' | null;
  last_frame_at: number | null;
  retry_at: number | null;
  reason?: string;
}

export interface RecoverySnapshot {
  schema_version: 1;
  camera: 'none' | 'selection-required' | 'discovery-unavailable' | 'detected';
  preview: PreviewRecovery;
  analysis: {
    state: 'none' | 'starting' | 'running' | 'stopped' | 'faulted';
    history_scope: 'usb-port' | 'camera-id' | 'unknown';
    fault: z.infer<typeof faultSchema> | null;
    restart: { digest: string; ready: boolean; reason?: string } | null;
  };
}

export function recoverySnapshot(snapshot: ControlSnapshot, preview: PreviewRecovery): RecoverySnapshot {
  const detected = snapshot.cameras.filter(camera => camera.discovered);
  const selected = detected.find(camera => camera.id === snapshot.camera);
  const entry = activationSchema.safeParse(selected?.state);
  const analysis: RecoverySnapshot['analysis'] = { state: 'none',
    history_scope: selected ? selected.id.startsWith('/dev/v4l/by-path/') ? 'usb-port' : 'camera-id' : 'unknown',
    fault: null, restart: null };
  if (entry.success && entry.data.active) {
    const { active, run, fault } = entry.data;
    analysis.fault = run?.fault ?? fault ?? null;
    analysis.state = run?.fault ? 'faulted'
      : run?.state === 'starting' ? 'starting'
      : run?.state === 'running' ? 'running'
      : analysis.fault ? 'faulted' : 'stopped';
    if (analysis.state === 'stopped' || analysis.state === 'faulted') {
      const prepared = snapshot.packages.some(item => item?.digest === active.digest && item?.ready === true);
      const compatible = !Object.keys(active.config ?? {}).length;
      analysis.restart = { digest: active.digest, ready: prepared && compatible,
        ...(!compatible ? { reason: 'The saved analysis has custom settings. Prepare and review those exact settings before restarting.' }
          : !prepared ? { reason: 'Prepare this saved analysis for the current device runtime before restarting.' } : {}) };
    }
  }
  const previewStatus = selected && preview.state !== 'live'
    && analysis.state !== 'running' && analysis.state !== 'starting' && snapshot.capabilities?.preview?.raw !== true
    ? { ...preview, reason: 'This device does not advertise raw camera preview. Restart a ready analysis using its reviewed control, or update the device FrameLab runtime.' }
    : preview;
  return { schema_version: 1,
    camera: snapshot.cameraDiscoveryError ? 'discovery-unavailable' : selected ? 'detected'
      : detected.length ? 'selection-required' : 'none',
    preview: previewStatus, analysis };
}
