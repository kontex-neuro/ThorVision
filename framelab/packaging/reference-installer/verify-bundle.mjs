import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const bundleRoot = dirname(fileURLToPath(import.meta.url));
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyBundle(root = bundleRoot) {
  const manifest = JSON.parse(readFileSync(resolve(root, 'distribution-manifest.json'), 'utf8'));
  if (manifest.schema !== 'thorvision.framelab-distribution/1' || !manifest.files) {
    throw new Error('Unsupported distribution manifest. Obtain a complete FrameLab ZIP.');
  }
  for (const [name, expected] of Object.entries(manifest.files)) {
    const path = resolve(root, name);
    if (!path.startsWith(resolve(root) + sep) || !/^[a-f0-9]{64}$/.test(expected)) {
      throw new Error(`Invalid distribution file record: ${name}`);
    }
    let info;
    try { info = lstatSync(path); } catch { throw new Error(`Missing distribution file: ${name}`); }
    if (!info.isFile() || info.isSymbolicLink() || sha256(readFileSync(path)) !== expected) {
      throw new Error(`Distribution file changed: ${name}. Extract the original ZIP again.`);
    }
  }
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const manifest = verifyBundle();
    console.log(JSON.stringify({ ok: true, version: manifest.version, filesChecked: Object.keys(manifest.files).length }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
