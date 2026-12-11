import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { CameraRegion } from '../camera-region.js';
import { picker, type Point } from './area-picker.js';

it('saves four polygon corners forming a square in original source pixels in each drag quadrant', async () => {
  for (const source of [[1280, 720], [600, 1000]] satisfies Point[]) {
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const p = await picker(source);
      p.select('square');
      const start: Point = [300, 300], end: Point = [300 + dx * 120, 300 + dy * 180];
      p.pointer('down', start); p.pointer('move', end); assert.equal(p.writes(), 0);
      p.pointer('up', end); await p.commit();
      const shape = p.stored(); assert.equal(shape?.kind, 'polygon');
      if (shape?.kind !== 'polygon') throw new Error('Expected a saved square');
      const points = shape.points.map(([x, y]) => [Math.round(x * source[0]), Math.round(y * source[1])]);
      const x = dx < 0 ? 120 : 300, y = dy < 0 ? 120 : 300;
      assert.deepEqual(points, [[x, y], [x + 180, y], [x + 180, y + 180], [x, y + 180]]);
    }
  }
});

it('clips at the image edge and preserves old shapes after taps or interrupted drags', async () => {
  const source: Point = [640, 480];
  const legacy: CameraRegion = { kind: 'circle', source, center: [.5, .5], radiusX: .15, radiusY: .2 };
  const p = await picker(source, legacy);
  p.select('square');
  p.pointer('down', [30, 20]); p.pointer('up', [30, 20]); await p.commit();
  p.pointer('down', [30, 20]); p.pointer('move', [300, 100]); p.pointer('cancel', [300, 100]); await p.commit();
  assert.equal(p.writes(), 0); assert.deepEqual(p.stored(), legacy);
  p.pointer('down', [625, 100]); p.pointer('up', [640, 460]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'polygon', source, points: [[625/640, 100/480], [1, 100/480], [1, 115/480], [625/640, 115/480]] });
});

it('draws with both keyboard corners and only offers aspect reconfirmation for a genuine square', async () => {
  const source: Point = [600, 1000], p = await picker(source);
  p.select('square');
  p.key('Enter'); p.key('ArrowRight'); p.key('ArrowDown'); await p.commit(); assert.equal(p.writes(), 0);
  p.key('Enter'); await p.commit(); const square = p.stored();
  assert.equal(square?.kind, 'polygon'); if (!square) throw new Error('Missing keyboard square');
  const landscape = await picker([1280, 720], square);
  assert.equal(landscape.get('region-confirm').disabled, false);
  await landscape.commit(); const refit = landscape.stored(); assert.equal(refit?.kind, 'polygon');
  const diamond: CameraRegion = { kind: 'polygon', source, points: [[.5, .1], [.8, .4], [.5, .7], [.2, .4]] };
  const legacy = await picker([1280, 720], diamond);
  assert.equal(legacy.get('region-confirm').disabled, true); await legacy.commit(); assert.equal(legacy.writes(), 0);
  legacy.get('region-clear').onclick(); await legacy.commit(); assert.equal(legacy.stored(), null);
});

it('starts with rectangle, clamps each endpoint independently, and preserves that geometry when switching tools', async () => {
  const source: Point = [600,1000], p = await picker(source);
  assert.equal(p.get('region-rectangle')['aria-pressed'], 'true');
  assert.equal(p.get('region-square')['aria-pressed'], 'false');
  p.pointer('down', [380,430]); p.pointer('move', [-45,365]); p.pointer('up', [-45,365]);
  assert.equal(p.writes(), 0);
  p.select('square'); assert.equal(p.get('region-square')['aria-pressed'], 'true');
  assert.equal(p.get('region-confirm').disabled, false);
  await p.commit();
  const rectangle = p.stored();
  assert.deepEqual(rectangle, { kind: 'polygon', source, points: [[0,.365],[380/600,.365],[380/600,.43],[0,.43]] });
  assert.ok(rectangle);
  const reopened = await picker(source, rectangle);
  assert.equal(reopened.get('region-rectangle')['aria-pressed'], 'true');
  reopened.select('square');
  await reopened.commit(); assert.equal(reopened.writes(), 0);
  const rotated = await picker([1000,600], rectangle);
  assert.equal(rotated.get('region-confirm').disabled, true, 'a rectangle requires a fresh outline after an aspect change');
});

it('keeps the original tool for a keyboard gesture in progress and the next gesture uses the selected tool', async () => {
  const source: Point = [800,400], p = await picker(source);
  p.key('Enter'); p.key('ArrowRight'); p.key('ArrowRight'); p.key('ArrowDown');
  p.select('square'); assert.equal(p.get('region-confirm').disabled, true); p.key('Enter'); await p.commit();
  assert.deepEqual(p.stored(), { kind:'polygon', source, points:[[.5,.5],[.525,.5],[.525,.525],[.5,.525]] });
  const next = await picker(source);
  next.select('square'); next.pointer('down', [100,100]); next.pointer('up', [160,130]); next.select('rectangle');
  await next.commit(); const saved = next.stored();
  assert.deepEqual(saved, {kind:'polygon', source, points:[[.125,.25],[.2,.25],[.2,.4],[.125,.4]]});
  assert.ok(saved);
  const reopened = await picker(source,saved); assert.equal(reopened.get('region-square')['aria-pressed'], 'true');
  reopened.select('rectangle'); reopened.pointer('down',[100,100]); reopened.pointer('up',[160,130]); await reopened.commit();
  assert.deepEqual(reopened.stored(), {kind:'polygon', source, points:[[.125,.25],[.2,.25],[.2,.325],[.125,.325]]});
});

it('rejects a zero-width or zero-height rectangle and leaves legacy geometry intact on cancelled gestures', async () => {
  const source: Point = [640,480];
  const legacy: CameraRegion = {kind:'polygon', source, points:[[0,0],[.4,.1],[.9,.65],[.5,.4]]};
  const p = await picker(source, legacy);
  assert.equal(p.get('region-rectangle')['aria-pressed'], 'true');
  for (const end of [[90,110],[180,90]] satisfies Point[]) {
    p.pointer('down',[90,90]); p.pointer('up',end); await p.commit();
  }
  p.pointer('down',[90,90]); p.pointer('move',[150,120]); p.pointer('cancel',[150,120]); await p.commit();
  assert.equal(p.writes(), 0); assert.deepEqual(p.stored(),legacy);
});
