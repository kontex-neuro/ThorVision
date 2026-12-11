import { z } from 'zod';

const capability = z.object({ limits: z.unknown().optional(), time_sync: z.unknown().optional() });
const limits = z.object({ max_active_cameras: z.number().int().positive() });
const timeSync = z.object({
    utc: z.string().datetime({ offset: true }),
    synchronized: z.boolean().nullable(),
    source: z.string().max(255).nullable(),
    available: z.boolean(),
});

/** Additive diagnostics for new devices, with an explicit unknown state for old firmware. */
export function deviceReadiness(value: unknown, now = Date.now()) {
  const parsed = capability.safeParse(value);
  const data = parsed.success ? parsed.data : undefined;
  const parsedLimits = limits.safeParse(data?.limits);
  const analysisLimit = parsedLimits.success ? parsedLimits.data.max_active_cameras : null;
  const parsedTime = timeSync.safeParse(data?.time_sync);
  const time = parsedTime.success ? parsedTime.data : undefined;
  const clockSkewSeconds = time ? Math.round((Date.parse(time.utc) - now) / 1000) : null;
  const timeStatus = clockSkewSeconds !== null && Math.abs(clockSkewSeconds) > 120 ? 'skewed'
    : !time?.available || time.synchronized === null ? 'unavailable'
    : time.synchronized ? 'synchronized' : 'unsynchronized';
  const timeMessage = {
    skewed: 'Device clock differs from this PC by over two minutes. Ask the device administrator to check NTP before downloading dependencies.',
    unavailable: 'Device time status unavailable. The device administrator can check its NTP service.',
    synchronized: 'Device time synchronized',
    unsynchronized: 'Device time is not synchronized. Ask the device administrator to check its NTP server.',
  }[timeStatus];
  const capacity = analysisLimit === null ? '' : analysisLimit + ' analysis slot' + (analysisLimit === 1 ? '' : 's');
  return { analysisLimit, timeStatus, clockSkewSeconds, synchronized: time?.synchronized ?? null,
    source: time?.source ?? null, message: [capacity, timeMessage].filter(Boolean).join(' · '),
    warning: timeStatus === 'skewed' || timeStatus === 'unsynchronized' ? timeMessage : null };
}
