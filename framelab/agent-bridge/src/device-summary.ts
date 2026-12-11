import type { DeviceClient } from './device.js';
import { deviceReadiness } from './device-readiness.js';

export interface DeviceSummary { online: boolean; text: string }
type Source = Pick<DeviceClient, 'url' | 'capabilities' | 'state' | 'cameras'>;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); })])
    .finally(() => clearTimeout(timer));
}

/** One short line for people starting FrameLab: reachability, cameras, analyses and clock. Reads only. */
export async function summarizeDevice(device: Source, options: { now?: number; timeoutMs?: number } = {}): Promise<DeviceSummary> {
  const host = new URL(device.url).hostname, timeout = options.timeoutMs ?? 5000;
  const [capabilities, state, cameras] = await Promise.allSettled([
    within(device.capabilities(), timeout), within(device.state(), timeout), within(device.cameras(), timeout)]);
  if (capabilities.status === 'rejected' || state.status === 'rejected')
    return { online: false, text: `Not reachable at ${host}. Check that the device is on and connected to this PC.` };
  const parts = [host, 'online'];
  if (cameras.status === 'rejected' || !Array.isArray(cameras.value)) parts.push('cameras unavailable');
  else {
    const count = cameras.value.filter(camera => typeof camera?.stable_id === 'string' && camera.stable_id).length;
    parts.push(count ? plural(count, 'camera', 'cameras') : 'no cameras');
  }
  const entries = Object.values<any>(state.value?.cameras ?? {}).filter(entry => entry?.active);
  const faults = entries.filter(entry => entry.run?.state === 'faulted').length;
  const running = entries.length - faults;
  parts.push(running ? plural(running, 'analysis running', 'analyses running') : 'no analysis running');
  if (faults) parts.push(plural(faults, 'analysis fault', 'analysis faults'));
  const clock = deviceReadiness(capabilities.value, options.now);
  if (clock.timeStatus === 'synchronized') parts.push('clock synced');
  else if (clock.timeStatus === 'unsynchronized') parts.push('clock not synced');
  else if (clock.timeStatus === 'skewed') parts.push(`clock off by ${Math.round(Math.abs(clock.clockSkewSeconds ?? 0) / 60)} min`);
  return { online: true, text: parts.join(' · ') };
}
