import assert from 'node:assert/strict';
import { it } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PanelStateStore } from '../panel-state.js';

const DEVICE = 'http://127.0.0.1:9/framelab';
const OTHER_DEVICE = 'http://192.168.1.20/framelab';
const id = (n: number) => n.toString(16).padStart(64, '0');
const workspace = () => mkdtempSync(join(tmpdir(), 'framelab-panel-state-'));
const deviceDir = (store: PanelStateStore) => store.path!.replace(/\.json$/, '');

it('second writer does not erase unrelated slots or formats (stale instances)', async () => {
  const ws = workspace();
  const a = new PanelStateStore(ws, DEVICE), b = new PanelStateStore(ws, DEVICE);
  await a.setSlots(['left', 'right']);
  await b.setFormat('third', id(3));
  await a.setFormat('first', id(1));
  const c = new PanelStateStore(ws, DEVICE);
  assert.deepEqual(c.slots, ['left', 'right']);
  assert.equal(c.format('third'), id(3));
  assert.equal(c.format('first'), id(1));
  // Already-open instances observe each other's committed preferences.
  assert.deepEqual(b.slots, ['left', 'right']);
  assert.equal(a.format('third'), id(3));
  await b.setSlots(['right', null]);
  assert.deepEqual(a.slots, ['right', null]);
  assert.equal(c.path, a.path);
});

it('concurrent unflushed writes from many instances all survive, repeated', async () => {
  const ws = workspace();
  for (let round = 0; round < 5; round++) {
    const stores = Array.from({ length: 6 }, () => new PanelStateStore(ws, DEVICE));
    await Promise.all(stores.map((store, i) => store.setFormat(`cam-${i}`, id(round * 10 + i))));
    await Promise.all(stores.map((store) => store.setSlots([`round-${round}`, null])));
    const fresh = new PanelStateStore(ws, DEVICE);
    stores.forEach((_, i) => assert.equal(fresh.format(`cam-${i}`), id(round * 10 + i)));
    assert.deepEqual(fresh.slots, [`round-${round}`, null]);
  }
  // Same choice set twice is idempotent; latest choice per camera wins.
  const store = new PanelStateStore(ws, DEVICE);
  await store.setFormat('cam-0', id(99));
  await store.setFormat('cam-0', id(99));
  await store.setFormat('cam-0', id(100));
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam-0'), id(100));
  assert.deepEqual(readdirSync(join(deviceDir(store), 'formats')).filter((n) => n.endsWith('.tmp')), []);
});

it('separate processes setting distinct camera formats do not lose each other', async () => {
  const ws = workspace();
  const module = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'panel-state.js')).href;
  const child = (prefix: string, base: number) => new Promise<void>((resolve, reject) => {
    const script = `const { PanelStateStore } = await import(${JSON.stringify(module)});
      const [ws, device, prefix, base] = process.argv.slice(1);
      const store = new PanelStateStore(ws, device);
      for (let i = 0; i < 15; i++) {
        await store.setFormat(prefix + i, (Number(base) + i).toString(16).padStart(64, '0'));
        await store.setSlots([prefix, String(i)]);
      }`;
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script, ws, DEVICE, prefix, String(base)], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk) => { stderr += chunk; });
    proc.on('error', reject);
    proc.on('exit', (status) => status === 0 ? resolve() : reject(new Error(`child exited ${status}: ${stderr}`)));
  });
  await Promise.all([child('a', 100), child('b', 200)]);
  const store = new PanelStateStore(ws, DEVICE);
  for (let i = 0; i < 15; i++) {
    assert.equal(store.format(`a${i}`), id(100 + i));
    assert.equal(store.format(`b${i}`), id(200 + i));
  }
  const slots = store.slots;
  assert.ok(slots && ['a', 'b'].includes(slots[0]!) && slots[1] === '14');
});

it('partitions state per device in one workspace', async () => {
  const ws = workspace();
  const one = new PanelStateStore(ws, DEVICE), two = new PanelStateStore(ws, OTHER_DEVICE);
  assert.notEqual(one.path, two.path);
  await one.setSlots(['a', 'b']);
  await one.setFormat('cam', id(1));
  await two.setFormat('cam', id(2));
  assert.equal(two.slots, null);
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam'), id(1));
  assert.equal(new PanelStateStore(ws, OTHER_DEVICE).format('cam'), id(2));
  // A file claiming to belong to another device is ignored rather than trusted.
  writeFileSync(two.path!, JSON.stringify({ version: 1, device: DEVICE, slots: ['x', 'y'], formats: {} }));
  assert.equal(new PanelStateStore(ws, OTHER_DEVICE).slots, null);
});

it('ignores corrupt or invalid stored data and recovers on the next write', async () => {
  const ws = workspace();
  const store = new PanelStateStore(ws, DEVICE);
  mkdirSync(dirname(store.path!), { recursive: true });
  writeFileSync(store.path!, '{ not json');
  assert.equal(new PanelStateStore(ws, DEVICE).slots, null);
  writeFileSync(store.path!, JSON.stringify({ version: 1, device: DEVICE, slots: ['', 5], formats: {} }));
  assert.equal(new PanelStateStore(ws, DEVICE).slots, null);
  await store.setSlots(['ok', null]);
  assert.deepEqual(new PanelStateStore(ws, DEVICE).slots, ['ok', null]);

  await store.setFormat('cam', id(7));
  const formats = join(deviceDir(store), 'formats');
  const [file] = readdirSync(formats);
  writeFileSync(join(formats, file), JSON.stringify({ version: 1, device: DEVICE, camera: 'other', choice: id(8) }));
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam'), undefined);
  writeFileSync(join(formats, file), 'garbage');
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam'), undefined);
  // An instance that already read a good value keeps it while the file is unreadable.
  assert.equal(store.format('cam'), id(7));

  // Invalid inputs are rejected without touching memory or disk.
  await assert.rejects(store.setFormat('cam', 'not-a-digest'), TypeError);
  await assert.rejects(store.setFormat('', id(1)), TypeError);
  await assert.rejects(store.setSlots(['', null]), TypeError);
  await assert.rejects(store.setSlots([1, 2] as never), TypeError);
  assert.deepEqual(new PanelStateStore(ws, DEVICE).slots, ['ok', null]);
});

it('reads legacy single-file state and keeps its formats when slots change', async () => {
  const ws = workspace();
  const store = new PanelStateStore(ws, DEVICE);
  mkdirSync(dirname(store.path!), { recursive: true });
  writeFileSync(store.path!, JSON.stringify({ version: 1, device: DEVICE, slots: ['l', 'r'], formats: { old: id(5) } }));
  const legacy = new PanelStateStore(ws, DEVICE);
  assert.deepEqual(legacy.slots, ['l', 'r']);
  assert.equal(legacy.format('old'), id(5));
  await legacy.setSlots(['n', null]);
  await legacy.setFormat('new', id(6));
  const reopened = new PanelStateStore(ws, DEVICE);
  assert.equal(reopened.format('old'), id(5));
  assert.equal(reopened.format('new'), id(6));
  // The legacy file stays readable by older bridges.
  const raw = JSON.parse(readFileSync(store.path!, 'utf8'));
  assert.deepEqual(raw, { version: 1, device: DEVICE, slots: ['n', null], formats: { old: id(5) } });
  await reopened.setFormat('old', id(9));
  assert.equal(new PanelStateStore(ws, DEVICE).format('old'), id(9));
});

it('rejects failed writes, does not report them as applied, and allows retry', async () => {
  const ws = workspace();
  const store = new PanelStateStore(ws, DEVICE);
  await store.setSlots(['kept', null]);
  // A directory where the slots file belongs makes the rename fail.
  rmSync(store.path!);
  mkdirSync(join(store.path!, 'blocker'), { recursive: true });
  await assert.rejects(store.setSlots(['lost', null]));
  assert.deepEqual(store.slots, ['kept', null], 'failed write is not visible as applied');
  rmSync(store.path!, { recursive: true });
  await store.setSlots(['retried', null]);
  assert.deepEqual(new PanelStateStore(ws, DEVICE).slots, ['retried', null]);

  // A file where the formats directory belongs makes format writes fail.
  const formats = join(deviceDir(store), 'formats');
  mkdirSync(deviceDir(store), { recursive: true });
  writeFileSync(formats, 'x');
  const pending = store.setFormat('cam', id(1));
  assert.equal(store.format('cam'), id(1), 'pending write is visible to its writer');
  await assert.rejects(pending);
  assert.equal(store.format('cam'), undefined);
  await store.flush();
  rmSync(formats);
  await store.setFormat('cam', id(1));
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam'), id(1));
  assert.deepEqual(readdirSync(dirname(store.path!)).filter((n) => n.endsWith('.tmp')), []);
});

it('caps stored formats to the most recent choices', async () => {
  const ws = workspace();
  const store = new PanelStateStore(ws, DEVICE);
  for (let i = 0; i < 70; i++) await store.setFormat(`cam-${i}`, id(i));
  const files = readdirSync(join(deviceDir(store), 'formats'));
  assert.ok(files.length <= 64, `${files.length} format files`);
  assert.equal(new PanelStateStore(ws, DEVICE).format('cam-69'), id(69));
});

it('memory-only stores keep state without touching disk', async () => {
  const store = new PanelStateStore('', DEVICE);
  assert.equal(store.path, undefined);
  await store.setSlots(['a', null]);
  await store.setFormat('cam', id(1));
  await store.flush();
  assert.deepEqual(store.slots, ['a', null]);
  assert.equal(store.format('cam'), id(1));
  assert.equal(new PanelStateStore('', DEVICE).slots, null);
});

it('keeps state files private and free of unrelated data', { skip: process.platform === 'win32' }, async () => {
  const ws = workspace();
  const store = new PanelStateStore(ws, DEVICE);
  await store.setSlots(['a', null]);
  await store.setFormat('cam', id(1));
  assert.equal(statSync(dirname(store.path!)).mode & 0o777, 0o700);
  assert.equal(statSync(store.path!).mode & 0o777, 0o600);
  const formats = join(deviceDir(store), 'formats');
  assert.equal(statSync(formats).mode & 0o777, 0o700);
  for (const name of readdirSync(formats)) assert.equal(statSync(join(formats, name)).mode & 0o777, 0o600);
});

it('saved profile numbers survive competing workbenches, deletion and restart', async () => {
  const ws = workspace();
  try {
    const a = new PanelStateStore(ws, DEVICE), b = new PanelStateStore(ws, DEVICE);
    assert.equal((await a.profileNumbers([id(1)])).get(id(1)), 1);
    await Promise.all([a.profileNumbers([id(2), id(3)]), b.profileNumbers([id(4), id(2)])]);
    const old = await a.profileNumbers([id(2), id(3), id(4)]);
    assert.deepEqual([...old.values()].sort((x, y) => x - y), [1, 2, 3, 4]);
    const restarted = new PanelStateStore(ws, DEVICE);
    const next = await restarted.profileNumbers([id(3), id(5)]);
    assert.equal(next.get(id(3)), old.get(id(3)));
    assert.equal(next.get(id(5)), 5);
    assert.equal((await new PanelStateStore(ws, OTHER_DEVICE).profileNumbers([id(3)])).get(id(3)), 1);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});
