import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { regionGeometry, sameAspect, type CameraRegion } from '../camera-region.js';
import { PanelStateStore } from '../panel-state.js';

const circle: CameraRegion = { kind: 'circle', source: [1600, 900], center: [.25, .4], radiusX: .1125, radiusY: .2 };
const polygon: CameraRegion = { kind: 'polygon', source: [640, 480], points: [[0, 0], [1, 0], [1, 1], [.4, .5], [0, 1]] };

it('accepts a circle with equal pixel radii and a concave polygon in source coordinates', () => {
  assert.deepEqual(regionGeometry.parse(circle), circle);
  assert.deepEqual(regionGeometry.parse(polygon), polygon);
  assert.ok(sameAspect(circle.source, [1280, 720]));
  assert.ok(!sameAspect(circle.source, [720, 1280]));
});

it('rejects malformed, crossed, duplicated or zero-area boundaries before persistence', () => {
  for (const value of [
    { ...circle, radiusX: .4 }, { ...circle, center: [.03, .2] }, { ...circle, radiusY: 0 },
    { ...polygon, source: [0, 4] }, { ...polygon, points: [[0, 0], [1, 0]] },
    { ...polygon, points: [[0, 0], [.5, 0], [1, 0]] },
    { ...polygon, points: [[0, 0], [1, 1], [0, 1], [.75, 0]] },
    { ...polygon, points: [[0, 0], [1, .2], [1, .2], [0, .8]] },
    { ...polygon, points: [[0, 0], [1.1, .5], [1, 1]] },
  ]) assert.equal(regionGeometry.safeParse(value).success, false, JSON.stringify(value));
});

it('isolates simultaneous camera saves across workbenches and devices, survives restart and clears one camera', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'framelab-region-'));
  try {
    const store = new PanelStateStore(dir, 'http://dev-a/framelab');
    const peer = new PanelStateStore(dir, 'http://dev-a/framelab');
    const other = new PanelStateStore(dir, 'http://dev-b/framelab');
    await Promise.all([store.setRegion('/view-A', circle), peer.setRegion('__proto__', polygon), other.setRegion('/view-A', polygon)]);
    const reopened = new PanelStateStore(dir, 'http://dev-a/framelab');
    assert.deepEqual(reopened.region('/view-A'), circle);
    assert.deepEqual(reopened.region('__proto__'), polygon);
    assert.deepEqual(other.region('/view-A'), polygon);
    await reopened.setRegion('/view-A', null);
    assert.equal(store.region('/view-A'), null);
    assert.deepEqual(store.region('__proto__'), polygon);
    assert.deepEqual(other.region('/view-A'), polygon);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
