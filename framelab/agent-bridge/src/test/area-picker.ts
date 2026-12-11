import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { regionGeometry, type CameraRegion } from '../camera-region.js';

const page = readFileSync(new URL('../../control-ui/regions.js', import.meta.url), 'utf8');
export type Point = [number, number];
export type AreaTool = 'rectangle' | 'square' | 'circle';

/** Opens the area editor from control-ui/regions.js in a stand-in DOM. Points are original source pixels. */
export async function picker(source: Point, saved?: CameraRegion) {
  // Drive the same pointer, keyboard and Save handlers as a browser. The image bounds are
  // deliberately offset and scaled so coordinates taken against the surrounding dialog would fail.
  const ctx = new Proxy({}, { get: () => () => {} });
  const canvas = { getContext: () => ctx, focus() {}, setPointerCapture() {}, style: {} as Record<string, string>,
    getBoundingClientRect: () => ({ left: 13, top: 21, width: source[0] / 4, height: source[1] / 4 }) };
  const editor = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const nodes = new Map<string, Record<string, any>>([['region-canvas', canvas], ['region-editor', editor]]);
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, { focus() {}, setAttribute(this: Record<string, unknown>, key: string, value: string) { this[key] = value; } });
    return nodes.get(id)!;
  };
  const browser = runInNewContext(page + '; FrameLabRegions', { document: { getElementById: get },
    createImageBitmap: async () => ({ width: source[0] / 2, height: source[1] / 2, close() {} }) });
  let writes = 0, stored: CameraRegion | null = saved ?? null;
  await browser.open({ name: 'A', preview: 'Preview 1', region: saved, frame: { source, blob: {}, width: source[0] / 2,
    height: source[1] / 2, shownAt: 0 }, unavailable: () => '', save: async (value: CameraRegion | null) => {
      writes++; stored = value && regionGeometry.parse(JSON.parse(JSON.stringify(value)));
    } });
  const pointer = (action: string, [x, y]: Point) => get('region-canvas')['onpointer' + action](
    { clientX: x / 4 + 13, clientY: y / 4 + 21, pointerId: 7, button: 0 });
  const key = (key: string) => get('region-canvas').onkeydown({ key, shiftKey: true, preventDefault() {} });
  const select = (tool: AreaTool) => get('region-' + tool).onclick();
  return { pointer, key, get, select, hover: (point: Point) => pointer('move', point), cursor: () => canvas.style.cursor,
    commit: () => get('region-confirm').onclick(), writes: () => writes, stored: () => stored };
}
