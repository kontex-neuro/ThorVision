import hashlib
import io
import json
import os
import stat
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

from stage import stage


def digest(data):
    return hashlib.sha256(data).hexdigest()


def handoff(root, extra=None):
    files = {'framelab-setup.mjs': b'launcher', 'framelab-setup.html': b'<html>',
             'payload/FrameLab/install-framelab.mjs': b'installer',
             'payload/FrameLab/dependencies/_cacache/content-v2/sha512/ab/cd/' + 'e' * 124: b'tarball',
             **(extra or {})}
    record = {'schema': 'thorvision.agent-setup-handoff/1', 'runtimeVersion': '0.9.0',
              'runtimeArchiveSha256': 'ab' * 32, 'files': {name: digest(data) for name, data in files.items()}}
    files['handoff-manifest.json'] = json.dumps(record).encode()
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return root, files


WINDOWS_NODE = {'node.exe': b'MZ node', 'npm.cmd': b'shim', 'LICENSE': b'node licence', 'README.md': b'readme',
                'node_modules/npm/bin/npm-cli.js': b'npm cli', 'node_modules/npm/package.json': b'{}',
                'node_modules/corepack/dist/corepack.js': b'corepack'}


def windows_archive(path, members=None, top='node-v1.2.3-win-x64/'):
    with zipfile.ZipFile(path, 'w') as archive:
        for name, data in (WINDOWS_NODE if members is None else members).items():
            archive.writestr(top + name, data)
    return path


def macos_archive(path, links=None):
    with tarfile.open(path, 'w:gz') as archive:
        def add(name, data=None, mode=0o644, link=None):
            entry = tarfile.TarInfo('node-v1.2.3-darwin-arm64/' + name)
            entry.mode = mode
            if link is not None:
                entry.type, entry.linkname = tarfile.SYMTYPE, link
                archive.addfile(entry)
            else:
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        add('bin/node', b'mach-o node', 0o755)
        add('bin/npm', link='../lib/node_modules/npm/bin/npm-cli.js')
        add('lib/node_modules/npm/bin/npm-cli.js', b'npm cli', 0o755)
        add('lib/node_modules/corepack/dist/corepack.js', b'corepack')
        add('include/node/node.h', b'header')
        add('LICENSE', b'node licence')
        for name, target in (links or {}).items():
            add(name, link=target)
    return path


def pin(platform, archive):
    return {'version': '1.2.3', 'archives': {platform: {'file': archive.name, 'sha256': digest(archive.read_bytes())}}}


def staged_files(root):
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in root.rglob('*') if path.is_file()}


class StageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_windows_stage_holds_the_node_runtime_and_the_unchanged_setup_kit(self):
        kit, files = handoff(self.root / 'kit')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        result = stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))
        staged = staged_files(self.root / 'stage')
        self.assertEqual({name: data for name, data in staged.items() if name.startswith('node/')}, {
            'node/node.exe': b'MZ node', 'node/LICENSE': b'node licence',
            'node/node_modules/npm/bin/npm-cli.js': b'npm cli', 'node/node_modules/npm/package.json': b'{}'})
        self.assertEqual({name[len('setup/'):]: data for name, data in staged.items() if name.startswith('setup/')}, files)
        self.assertEqual(json.loads(staged['build-info.json']), {
            'schema': 'thorvision.framelab-installer-stage/1', 'product': 'ThorVision FrameLab Agent',
            'version': '0.9.0', 'platform': 'windows-x64',
            'node': {'version': '1.2.3', 'archive': archive.name, 'sha256': digest(archive.read_bytes())},
            'setup': {'runtimeArchiveSha256': 'ab' * 32, 'handoffManifestSha256': digest(files['handoff-manifest.json'])}})
        longest = max(staged, key=len)
        self.assertEqual(result, {'version': '0.9.0', 'platform': 'windows-x64', 'nodeVersion': '1.2.3',
                                  'stage': str((self.root / 'stage').resolve()), 'files': len(staged),
                                  'longestPath': longest, 'longestPathLength': len(longest)})

    def test_macos_stage_keeps_the_unix_layout_and_executable_node(self):
        kit, _ = handoff(self.root / 'kit')
        archive = macos_archive(self.root / 'node-v1.2.3-darwin-arm64.tar.gz')
        stage('macos-arm64', kit, archive, self.root / 'stage', pin('macos-arm64', archive))
        node = {name for name in staged_files(self.root / 'stage') if name.startswith('node/')}
        self.assertEqual(node, {'node/bin/node', 'node/lib/node_modules/npm/bin/npm-cli.js', 'node/LICENSE'})
        if os.name == 'posix':
            self.assertTrue((self.root / 'stage/node/bin/node').stat().st_mode & stat.S_IXUSR)

    @unittest.skipUnless(os.name == 'posix', 'Creating links needs extra rights on Windows')
    def test_keeps_links_that_stay_inside_npm(self):
        kit, _ = handoff(self.root / 'kit')
        archive = macos_archive(self.root / 'node-v1.2.3-darwin-arm64.tar.gz',
                                {'lib/node_modules/npm/node_modules/.bin/npm': '../../bin/npm-cli.js'})
        stage('macos-arm64', kit, archive, self.root / 'stage', pin('macos-arm64', archive))
        link = self.root / 'stage/node/lib/node_modules/npm/node_modules/.bin/npm'
        self.assertTrue(link.is_symlink())
        self.assertEqual(link.read_bytes(), b'npm cli')

    def test_rejects_an_npm_link_that_points_outside_npm(self):
        kit, _ = handoff(self.root / 'kit')
        archive = macos_archive(self.root / 'node-v1.2.3-darwin-arm64.tar.gz',
                                {'lib/node_modules/npm/node_modules/.bin/npm': '../../../../bin/node'})
        with self.assertRaisesRegex(ValueError, 'Unsupported entry in the Node.js archive'):
            stage('macos-arm64', kit, archive, self.root / 'stage', pin('macos-arm64', archive))
        self.assertFalse((self.root / 'stage').exists())

    def test_rejects_a_node_archive_that_differs_from_the_pinned_release(self):
        kit, _ = handoff(self.root / 'kit')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        expected = pin('windows-x64', archive)
        windows_archive(archive, {**WINDOWS_NODE, 'node.exe': b'MZ another build'})
        with self.assertRaisesRegex(ValueError, 'does not match the pinned'):
            stage('windows-x64', kit, archive, self.root / 'stage', expected)
        self.assertFalse((self.root / 'stage').exists())

    def test_rejects_a_setup_kit_changed_after_it_was_sealed(self):
        kit, _ = handoff(self.root / 'kit')
        (kit / 'payload/FrameLab/install-framelab.mjs').write_bytes(b'edited installer')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        with self.assertRaisesRegex(ValueError, 'missing or changed'):
            stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))
        self.assertFalse((self.root / 'stage').exists())

    def test_rejects_node_files_that_would_land_outside_the_stage(self):
        kit, _ = handoff(self.root / 'kit')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip',
                                  {**WINDOWS_NODE, 'node_modules/npm/../../../../escaped.js': b'outside'})
        with self.assertRaisesRegex(ValueError, 'Unsafe path in the Node.js archive'):
            stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))
        self.assertFalse((self.root / 'stage').exists())
        self.assertFalse((self.root / 'escaped.js').exists())

    def test_rejects_an_archive_without_the_node_executable(self):
        kit, _ = handoff(self.root / 'kit')
        members = {name: data for name, data in WINDOWS_NODE.items() if name != 'node.exe'}
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip', members)
        with self.assertRaisesRegex(ValueError, 'node.exe'):
            stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))

    def test_rejects_windows_paths_too_long_for_a_default_install_folder(self):
        # 196 characters inside the kit, 202 once staged under setup/.
        kit, _ = handoff(self.root / 'kit', {'payload/FrameLab/verification/' + 'r' * 154 + '/report.json': b'{}'})
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        with self.assertRaisesRegex(ValueError, 'too long for Windows'):
            stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))
        self.assertFalse((self.root / 'stage').exists())

    def test_keeps_an_existing_output_folder(self):
        kit, _ = handoff(self.root / 'kit')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        (self.root / 'stage').mkdir()
        (self.root / 'stage/earlier.txt').write_bytes(b'keep')
        with self.assertRaisesRegex(ValueError, 'new output folder'):
            stage('windows-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))
        self.assertEqual(staged_files(self.root / 'stage'), {'earlier.txt': b'keep'})

    def test_rejects_a_platform_without_a_pinned_runtime(self):
        kit, _ = handoff(self.root / 'kit')
        archive = windows_archive(self.root / 'node-v1.2.3-win-x64.zip')
        with self.assertRaisesRegex(ValueError, 'Unsupported installer platform'):
            stage('linux-x64', kit, archive, self.root / 'stage', pin('windows-x64', archive))


if __name__ == '__main__':
    unittest.main()
