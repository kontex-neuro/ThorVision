#!/usr/bin/env python3
"""Lay out the files that a FrameLab desktop installer installs.

The stage holds a private Node.js runtime, taken from the pinned official release, beside the
unchanged setup kit that build-package.py produced:

    node/              Node.js executable, its bundled npm and the Node.js licence
    setup/             the setup kit: FrameLab Setup launcher and payload/FrameLab
    build-info.json    version, platform and the identities of both inputs
"""
import argparse
import hashlib
import json
import posixpath
import stat
import sys
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tools/setup-kit/scripts'))
from collect_setup import load_files, verify_handoff  # noqa: E402

RUNTIME_FILE = Path(__file__).resolve().with_name('node-runtime.json')
# Windows opens at most 259 characters unless long paths are enabled. A 200-character budget leaves
# room for C:\Users\<17 characters>\AppData\Local\Programs\FrameLab and a separator.
WINDOWS_PATH_BUDGET = 200
# Node.js executable and bundled npm folder inside an official release archive.
LAYOUTS = {'windows': ('node.exe', 'node_modules/npm/'), 'macos': ('bin/node', 'lib/node_modules/npm/')}


def unsafe(name):
    return ('\\' in name or '\0' in name or ':' in name or name.startswith('/')
            or any(part in ('', '.', '..') for part in name.split('/')))


def read_node(archive, executable, npm):
    """Return the executable, npm and licence as {path: (bytes, mode)}; a link is (target, None)."""
    files, tops = {}, set()

    def selected(name):
        top, _, name = name.partition('/')
        tops.add(top)
        if name not in (executable, 'LICENSE') and not name.startswith(npm):
            return None
        if unsafe(name):
            raise ValueError('Unsafe path in the Node.js archive: ' + name)
        return name

    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            for item in source.infolist():
                name = None if item.is_dir() else selected(item.filename)
                if name is None:
                    continue
                if stat.S_ISLNK(item.external_attr >> 16):
                    raise ValueError('Unsupported link in the Node.js archive: ' + name)
                files[name] = (source.read(item), 0o755 if name == executable else 0o644)
    else:
        with tarfile.open(archive) as source:
            for item in source:
                name = None if item.isdir() else selected(item.name)
                if name is None:
                    continue
                if item.isfile():
                    files[name] = (source.extractfile(item).read(), item.mode & 0o755)
                elif item.issym() and name.startswith(npm) and not item.linkname.startswith('/') and posixpath.normpath(
                        posixpath.join(posixpath.dirname(name), item.linkname)).startswith(npm):
                    files[name] = (item.linkname, None)
                else:
                    raise ValueError('Unsupported entry in the Node.js archive: ' + name)
    if len(tops) != 1:
        raise ValueError('Expected one release folder in the Node.js archive')
    for required in (executable, npm + 'bin/npm-cli.js', 'LICENSE'):
        if not isinstance(files.get(required, (None,))[0], bytes):
            raise ValueError('The Node.js archive has no ' + required)
    return files


def stage(platform, handoff, node_archive, output, runtime=None):
    runtime = runtime or json.loads(RUNTIME_FILE.read_text(encoding='utf-8'))
    layout, pinned = LAYOUTS.get(platform.split('-')[0]), runtime['archives'].get(platform)
    if not layout or not pinned:
        raise ValueError('Unsupported installer platform: ' + platform)
    handoff, node_archive, output = (Path(p).resolve() for p in (handoff, node_archive, output))
    if output.exists():
        raise ValueError('Choose a new output folder; existing files are preserved: ' + str(output))
    record = verify_handoff(handoff)
    kit = load_files(handoff)
    sha = hashlib.sha256(node_archive.read_bytes()).hexdigest()
    if sha != pinned['sha256']:
        raise ValueError(f"{node_archive.name} SHA-256 {sha} does not match the pinned Node.js "
                         f"{runtime['version']} release {pinned['sha256']}")
    node = read_node(node_archive, *layout)
    info = {'schema': 'thorvision.framelab-installer-stage/1', 'product': 'ThorVision FrameLab Agent',
            'version': record['runtimeVersion'], 'platform': platform,
            'node': {'version': runtime['version'], 'archive': pinned['file'], 'sha256': sha},
            'setup': {'runtimeArchiveSha256': record['runtimeArchiveSha256'],
                      'handoffManifestSha256': hashlib.sha256(kit['handoff-manifest.json']).hexdigest()}}
    names = ['node/' + name for name in node] + ['setup/' + name for name in kit] + ['build-info.json']
    longest = max(names, key=len)
    if platform.startswith('windows') and len(longest) > WINDOWS_PATH_BUDGET:
        raise ValueError(f'Installed path is too long for Windows ({len(longest)} characters, '
                         f'budget {WINDOWS_PATH_BUDGET}): {longest}')
    for name, (data, mode) in node.items():
        path = output / 'node' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if mode is None:
            path.symlink_to(data)
        else:
            path.write_bytes(data)
            path.chmod(mode | 0o600)
    for name, data in kit.items():
        path = output / 'setup' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (output / 'build-info.json').write_text(json.dumps(info, indent=2) + '\n', encoding='utf-8')
    verify_handoff(output / 'setup')
    return {'version': info['version'], 'platform': platform, 'nodeVersion': runtime['version'], 'stage': str(output),
            'files': len(names), 'longestPath': longest, 'longestPathLength': len(longest)}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--platform', required=True, help='windows-x64 or macos-arm64')
    parser.add_argument('--handoff', type=Path, required=True, help='Setup kit folder written by build-package.py')
    parser.add_argument('--node-archive', type=Path, required=True,
                        help='Official Node.js archive for the platform, as pinned in node-runtime.json')
    parser.add_argument('--output', type=Path, required=True, help='New folder for the staged files')
    parser.add_argument('--node-runtime', type=Path, help='Pinned runtime record (default: node-runtime.json)')
    args = parser.parse_args()
    try:
        runtime = json.loads(args.node_runtime.read_text(encoding='utf-8')) if args.node_runtime else None
        print(json.dumps(stage(args.platform, args.handoff, args.node_archive, args.output, runtime), indent=2))
    except (ValueError, OSError, KeyError, tarfile.TarError, zipfile.BadZipFile) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
