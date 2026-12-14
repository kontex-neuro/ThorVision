import assert from 'node:assert/strict';
import { it } from 'node:test';
import { regionGeometry, type CameraRegion } from '../camera-region.js';

const circle: CameraRegion = { kind: 'circle', source: [1600, 900], center: [.25, .4], radiusX: .1125, radiusY: .2 };
const polygon: CameraRegion = { kind: 'polygon', source: [640, 480], points: [[0, 0], [1, 0], [1, 1], [.4, .5], [0, 1]] };

it('accepts a circle with equal pixel radii and a concave polygon in source coordinates', () => {
  assert.deepEqual(regionGeometry.parse(circle), circle);
  assert.deepEqual(regionGeometry.parse(polygon), polygon);
});

it('rejects malformed, crossed, duplicated or zero-area boundaries as Desktop would send them', () => {
  for (const value of [
    { ...circle, radiusX: .4 }, { ...circle, center: [.03, .2] }, { ...circle, radiusY: 0 },
    { ...polygon, source: [0, 4] }, { ...polygon, points: [[0, 0], [1, 0]] },
    { ...polygon, points: [[0, 0], [.5, 0], [1, 0]] },
    { ...polygon, points: [[0, 0], [1, 1], [0, 1], [.75, 0]] },
    { ...polygon, points: [[0, 0], [1, .2], [1, .2], [0, .8]] },
    { ...polygon, points: [[0, 0], [1.1, .5], [1, 1]] },
  ]) assert.equal(regionGeometry.safeParse(value).success, false, JSON.stringify(value));
});
