// Offline races in panel preview interest: controlled clock and deferred catalog reads, no device.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CameraCatalog, PanelViewers } from '../panel-viewers.js';
import type { PreviewHub } from '../preview-hub.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

it('a lone request completing after its demand TTL expired acquires nothing', async () => {
  let now = 0;
  const acquired: [string, number][] = [];
  const hub = { acquire: (_h: string, camera: string, ttl: number) => acquired.push([camera, ttl]),
    release() {}, releaseExcept() {} } as unknown as PreviewHub;
  const viewers = new PanelViewers(hub, 5000, () => now);
  const catalog = new CameraCatalog(() => read.promise, 3000, () => now);
  const read = deferred<unknown[]>();
  const request = { viewer: 'v', seq: 1, slots: ['a', null] as [string, null], visible: ['a'] };

  assert.equal(viewers.begin('v', 1), true);
  const known = catalog.known();
  now += 15_000; // stale catalog lookup; the viewer sends nothing meanwhile
  read.resolve([{ stable_id: 'a' }]);
  const ids = await known;
  assert.equal(viewers.current('v', 1), false);
  assert.deepEqual([...viewers.apply(request, ids!)], []);
  assert.deepEqual(acquired, []);
  assert.equal(viewers.size, 0);

  // Normal recovery: a newer request is accepted and its hold is bounded by its own deadline.
  assert.equal(viewers.begin('v', 2), true);
  now += 1000;
  assert.deepEqual([...viewers.apply({ ...request, seq: 2 }, ids!)], ['a']);
  assert.deepEqual(acquired, [['a', 4000]]);
});

it('a catalog read started before a newer note() does not overwrite it', async () => {
  let now = 0;
  const read = deferred<unknown[]>();
  const catalog = new CameraCatalog(() => read.promise, 3000, () => now);
  const waiting = catalog.known();
  catalog.note(['b']); // authoritative: camera "a" was unplugged
  read.resolve([{ stable_id: 'a' }, { stable_id: 'b' }]);
  assert.deepEqual([...(await waiting)!], ['b']);
  now += 1;
  assert.deepEqual([...(await catalog.known())!], ['b']);
});
