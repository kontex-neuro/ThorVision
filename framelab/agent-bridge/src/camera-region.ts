import { z } from 'zod';

// Coordinates are fractions of the uncropped source frame, measured from its top-left corner.
const unit = z.number().min(0).max(1);
const dimension = z.number().int().min(1).max(65535);
export const regionSource = z.tuple([dimension, dimension]);
export function sameAspect([w, h]: [number, number], [w2, h2]: [number, number]) {
  return w * h2 === w2 * h;
}
const point = z.tuple([unit, unit]);
const positiveUnit = unit.gt(0);
type Point = z.infer<typeof point>;

function cross(a: Point, b: Point, c: Point) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  // Inclusive for overlapping/touching edges. Adjacent edges are skipped by the caller.
  for (const axis of [0, 1]) {
    if (Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
        Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])) return false;
  }
  return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
}

export const regionGeometry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('circle'), source: regionSource, center: point, radiusX: positiveUnit, radiusY: positiveUnit }),
  z.object({ kind: z.literal('polygon'), source: regionSource, points: z.array(point).min(3).max(64) }),
]).superRefine((shape, ctx) => {
  if (shape.kind === 'circle') {
    const [x, y] = shape.center;
    const [width, height] = shape.source;
    if (Math.abs(shape.radiusX * width - shape.radiusY * height) > 1e-6)
      ctx.addIssue({ code: 'custom', message: 'Draw a circle in the current source format.' });
    if (shape.radiusX > Math.min(x, 1 - x) + 1e-12 || shape.radiusY > Math.min(y, 1 - y) + 1e-12)
      ctx.addIssue({ code: 'custom', message: 'Keep the entire circle inside the image.' });
    return;
  }
  const pts = shape.points;
  if (pts.length < 3 || pts.length > 64) return;
  const area = pts.reduce((total, [x, y], i) => {
    const [nextX, nextY] = pts[(i + 1) % pts.length];
    return total + x * nextY - nextX * y;
  }, 0);
  if (Math.abs(area) < 1e-12 || new Set(pts.map(p => p.join(','))).size !== pts.length) {
    ctx.addIssue({ code: 'custom', message: 'Choose distinct vertices enclosing an area.' });
    return;
  }
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 2; j < pts.length; j++) {
      if (i === 0 && j + 1 === pts.length) continue;
      if (intersects(pts[i], pts[i + 1], pts[j], pts[(j + 1) % pts.length])) {
        ctx.addIssue({ code: 'custom', message: 'Trace the polygon in order without crossing its edges.' });
        return;
      }
    }
  }
});

export const regionRequest = z.object({ camera: z.string().min(1).max(1024), region: regionGeometry.nullable() });
export type CameraRegion = z.infer<typeof regionGeometry>;
