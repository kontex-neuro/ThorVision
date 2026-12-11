import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { CameraRegion } from '../camera-region.js';
import { picker, type Point } from './area-picker.js';

it('draws a circle from its center outward and saves a true circle in source pixels', async () => {
  const source: Point = [1280, 720], p = await picker(source);
  p.select('circle');
  assert.equal(p.get('region-circle')['aria-pressed'], 'true');
  assert.equal(p.get('region-rectangle')['aria-pressed'], 'false');
  assert.equal(p.get('region-square')['aria-pressed'], 'false');
  p.pointer('down', [400, 300]); p.pointer('move', [460, 380]); assert.equal(p.writes(), 0);
  p.pointer('up', [460, 380]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'circle', source, center: [400 / 1280, 300 / 720], radiusX: 100 / 1280, radiusY: 100 / 720 });
});

it('draws a circle with the keyboard from its center to its edge', async () => {
  const source: Point = [800, 400], p = await picker(source);
  p.select('circle');
  p.key('Enter'); p.key('ArrowRight'); p.key('ArrowRight'); p.key('Enter'); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'circle', source, center: [.5, .5], radiusX: 20 / 800, radiusY: 20 / 400 });
});

it('keeps a drawn circle inside the image and ignores a circle without a radius', async () => {
  const source: Point = [640, 480], p = await picker(source);
  p.select('circle');
  p.pointer('down', [50, 240]); p.pointer('up', [50, 240]); await p.commit();
  assert.equal(p.writes(), 0); assert.equal(p.get('region-confirm').disabled, true);
  p.pointer('down', [50, 240]); p.pointer('up', [300, 240]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'circle', source, center: [50 / 640, .5], radiusX: 50 / 640, radiusY: 50 / 480 });
});

it('reopens a saved circle with the circle tool selected', async () => {
  const source: Point = [640, 480];
  const p = await picker(source, { kind: 'circle', source, center: [.5, .5], radiusX: .15, radiusY: .2 });
  assert.equal(p.get('region-circle')['aria-pressed'], 'true');
  assert.equal(p.get('region-rectangle')['aria-pressed'], 'false');
});

const rectangle = (source: Point): CameraRegion => ({ kind: 'polygon', source, points: [[.25, .25], [.5, .25], [.5, .5], [.25, .5]] });

it('moves a saved area by dragging inside it and keeps its size', async () => {
  const source: Point = [800, 400], p = await picker(source, rectangle(source));
  p.hover([300, 150]); assert.equal(p.cursor(), 'move');
  p.hover([100, 50]); assert.equal(p.cursor(), 'crosshair');
  p.pointer('down', [300, 150]); p.pointer('move', [350, 170]); assert.equal(p.get('region-confirm').disabled, true);
  p.pointer('up', [350, 170]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'polygon', source, points: [[.3125, .3], [.5625, .3], [.5625, .55], [.3125, .55]] });
});

it('stops a moved area at the image edge', async () => {
  const source: Point = [800, 400], p = await picker(source, rectangle(source));
  p.pointer('down', [300, 150]); p.pointer('move', [900, 500]); p.pointer('up', [900, 500]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'polygon', source, points: [[.75, .75], [1, .75], [1, 1], [.75, 1]] });
  const circle = await picker([640, 480], { kind: 'circle', source: [640, 480], center: [.5, .5], radiusX: .15, radiusY: .2 });
  circle.pointer('down', [320, 240]); circle.pointer('up', [60, 60]); await circle.commit();
  assert.deepEqual(circle.stored(), { kind: 'circle', source: [640, 480], center: [.15, .2], radiusX: .15, radiusY: .2 });
});

it('leaves the area unchanged after a tap or an interrupted move', async () => {
  const source: Point = [800, 400], saved = rectangle(source), p = await picker(source, saved);
  p.pointer('down', [300, 150]); p.pointer('up', [300, 150]); await p.commit();
  p.pointer('down', [300, 150]); p.pointer('move', [350, 170]); p.pointer('cancel', [350, 170]); await p.commit();
  assert.equal(p.writes(), 0); assert.equal(p.get('region-confirm').disabled, true); assert.deepEqual(p.stored(), saved);
});

it('draws a new area when the drag starts outside the current one', async () => {
  const source: Point = [800, 400], p = await picker(source, rectangle(source));
  p.pointer('down', [500, 250]); p.pointer('up', [600, 350]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'polygon', source, points: [[.625, .625], [.75, .625], [.75, .875], [.625, .875]] });
});

it('moves an unsaved area and a traced polygon the same way', async () => {
  const source: Point = [800, 400], p = await picker(source);
  p.pointer('down', [100, 100]); p.pointer('up', [200, 200]);
  p.pointer('down', [150, 150]); p.pointer('up', [160, 170]); await p.commit();
  assert.deepEqual(p.stored(), { kind: 'polygon', source, points: [[110 / 800, 120 / 400], [210 / 800, 120 / 400], [210 / 800, 220 / 400], [110 / 800, 220 / 400]] });
  const tall: Point = [600, 1000];
  const diamond = await picker(tall, { kind: 'polygon', source: tall, points: [[.5, .1], [.8, .4], [.5, .7], [.2, .4]] });
  diamond.pointer('down', [300, 400]); diamond.pointer('up', [330, 350]); await diamond.commit();
  assert.deepEqual(diamond.stored(), { kind: 'polygon', source: tall, points: [[.55, .05], [.85, .35], [.55, .65], [.25, .35]] });
});
