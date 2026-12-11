import assert from 'node:assert/strict';
import { it } from 'node:test';
import { deviceReadiness } from '../device-readiness.js';

const now = Date.parse('2026-11-26T04:00:00Z');
const capacity = { limits: { max_active_cameras: 2 } };
const clock = { utc: '2026-11-26T04:00:01Z', available: true, synchronized: true, source: '192.168.10.1' };

it('reports advertised capacity and synchronized native time', () => {
  const result = deviceReadiness({ ...capacity, time_sync: clock }, now);
  assert.equal(result.analysisLimit, 2);
  assert.equal(result.timeStatus, 'synchronized');
  assert.equal(result.warning, null);
  assert.equal(result.clockSkewSeconds, 1);
  assert.equal(result.source, clock.source);
});

it('keeps old and malformed device diagnostics usable without losing a valid capacity', () => {
  assert.equal(deviceReadiness({ sdk: '0.1.0' }, now).timeStatus, 'unavailable');
  assert.equal(deviceReadiness(null, now).analysisLimit, null);
  const malformed = deviceReadiness({ ...capacity, time_sync: { utc: 'invalid' } }, now);
  assert.equal(malformed.analysisLimit, 2);
  assert.equal(malformed.timeStatus, 'unavailable');
  const unavailable = deviceReadiness({ ...capacity,
    time_sync: { ...clock, available: false, synchronized: null, source: null } }, now);
  assert.equal(unavailable.timeStatus, 'unavailable');
});

it('flags stale clock readings even when the daemon reports synchronization', () => {
  const result = deviceReadiness({ ...capacity, time_sync: { ...clock, utc: '2025-05-28T09:00:00Z' } }, now);
  assert.equal(result.timeStatus, 'skewed');
  assert.match(result.warning ?? '', /check NTP/);
  assert.doesNotMatch(result.warning ?? '', /analysis slots/);
  assert.match(result.message, /before downloading dependencies/);
  assert.equal(deviceReadiness({ ...capacity, time_sync: { ...clock, synchronized: false } }, now).timeStatus, 'unsynchronized');
});
