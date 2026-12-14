import base64
import hashlib
import io
import json
import shutil
import stat
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

from build_setup import INSTALLER_ADAPTERS, build_setup, encoded, flatten_history, source_fingerprint, verify_cache
from collect_setup import DEMO_REQUESTS, LAUNCHERS, REQUIRED, digest


NODE = shutil.which('node')


def runtime(files, fingerprint, version='1.0.0', edition=None):
    payload = b'locked dependency archive'
    integrity = 'sha512-' + base64.b64encode(hashlib.sha512(payload).digest()).decode()
    lock = {'packages': {'': {}, 'node_modules/example': {'version': version, 'integrity': integrity}}}
    members = {'package.json': encoded({'version': '0.2.0'}), 'dependency-lock.json': encoded(lock), **files}
    release = {'version': '0.2.0', 'source': {'treeSha256': fingerprint}, 'files': {n: digest(b) for n, b in members.items()}}
    if edition:
        release['edition'] = edition
    members['release.json'] = encoded(release)
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w:gz') as archive:
        for name, contents in members.items():
            entry = tarfile.TarInfo('package/' + name)
            entry.size = len(contents)
            archive.addfile(entry, io.BytesIO(contents))
    kit = {'runtime.tgz': data.getvalue(), 'install.mjs': b'installer', 'npm.mjs': b'npm', 'reproduce.mjs': b'reproduce'}
    record = {'artifact': 'runtime.tgz', 'sha256': digest(kit['runtime.tgz']), 'release': release,
              'installerFiles': {n: digest(kit[n]) for n in ['install.mjs', 'npm.mjs', 'reproduce.mjs']}}
    kit['release-manifest.json'] = encoded(record)
    return kit, integrity, payload


def write(root, files):
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def fixture(root, new_dependency_version='1.0.0', demo=False):
    bridge, skill = root / 'current bridge', root / 'skills/thorvision-framelab'
    source = {'src/gateway.ts': b'current source',
              'deployment/build.mjs': b'current builder', 'sdk-snapshot/README.md': b'SDK',
              'package.json': b'{"private":true}', 'package-lock.json': b'{"lockfileVersion":3}', 'tsconfig.json': b'{}',
              'plugins/thorvision-framelab/hooks/register.js': b'new native hook',
              'plugins/thorvision-framelab/hooks/start-mcp.mjs': b'development bootstrap',
              'plugins/thorvision-framelab/.mcp.json': b'development MCP',
              'plugins/thorvision-framelab/.claude-plugin/plugin.json': encoded({'name': 'thorvision-framelab', 'version': '0.3.2', 'userConfig': {}}),
              'plugins/thorvision-framelab/skills/digital-io/SKILL.md': (
                  b'---\nname: digital-io\nuser-invocable: false\n---\nhidden native skill\n')}
    write(bridge, source)
    (bridge.parent / 'LICENSE').write_bytes(b'license')
    write(skill, {'SKILL.md': b'new authoring skill'})
    write(skill.parent / 'thorvision-analytics', {'SKILL.md': b'compatibility'})
    current = {'sdk-snapshot/README.md': b'SDK',
               'skills/thorvision-framelab/SKILL.md': b'new authoring skill',
               'skills/thorvision-analytics/SKILL.md': b'compatibility'}
    if demo:
        assets = {'catalog.json': encoded({'schema': 'framelab.demo-catalog/1', 'options': [
            {'id': identifier, 'label': label, 'prompt': request}
            for identifier, (label, request) in DEMO_REQUESTS.items()]}),
            'recipes/person-detector/recipe.json': b'frozen recipe bytes',
            'recipes/three-zone-entries/recipe.json': b'other frozen recipe bytes'}
        assets.update({'prompts/' + identifier + '.md': ('# ' + label + '\n\n' + request + '\n').encode()
                       for identifier, (label, request) in DEMO_REQUESTS.items()})
        write(root / 'demo assets', assets)
        current.update({'demos/' + name: data for name, data in assets.items()})
    fresh, integrity, cached = runtime(current, source_fingerprint(bridge, NODE), new_dependency_version,
                                     edition='demo' if demo else None)
    write(root / 'fresh kit', fresh)
    old, _, _ = runtime({'sdk-snapshot/README.md': b'old SDK'}, 'old source')
    base = {n: b'reference' for n in REQUIRED if n != 'distribution-manifest.json'}
    base['USE-FRAMELAB.md'] = b'Open /thorvision-framelab:framelab-start and close with /framelab-off.'
    base.update({'runtime-kit/' + n: b for n, b in old.items()})
    base['claude/marketplace/thorvision-framelab/.claude-plugin/plugin.json'] = encoded({'name': 'thorvision-framelab', 'version': '0.3.1', 'userConfig': {'bridge_dir': {'type': 'directory'}}})
    base['claude/marketplace/.claude-plugin/marketplace.json'] = encoded({'plugins': [{'name': 'thorvision-framelab', 'version': '0.3.1'}]})
    base['claude/marketplace/thorvision-framelab/hooks/start-mcp.mjs'] = b'portable bootstrap'
    base['claude/marketplace/thorvision-framelab/.mcp.json'] = b'portable MCP'
    base['dependencies/cache.tgz'] = cached
    base['dependencies/manifest.json'] = encoded({'packages': [{'package': 'example', 'version': '1.0.0', 'integrity': integrity, 'cacheFile': 'cache.tgz'}]})
    base['verification/windows.json'] = b'{"historicalPassed":true}'
    if demo:
        base['DEMO-PROMPTS.md'] = b'Call get_demo_recipes and restore_demo_recipe with old hashes.'
    record = {'schema': 'thorvision.framelab-distribution/1', 'version': '0.2.0', 'claudeModVersion': '0.3.1',
              'runtimeArchiveSha256': json.loads(old['release-manifest.json'])['sha256'],
              'platforms': {'windowsX64': 'passed historical build'}, 'files': {n: digest(b) for n, b in base.items()}}
    base['distribution-manifest.json'] = encoded(record)
    write(root / 'base kit', base)
    return bridge, skill, root / 'base kit', root / 'fresh kit'


@unittest.skipUnless(NODE, 'Node is required to compare the maintained source fingerprint')
class BuildTests(unittest.TestCase):
    def test_current_installers_replace_native_mod_from_the_reference(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            (base / 'DEMO-PROMPTS.md').write_bytes(b'Historical demo instructions must not leak into the core edition.')
            base_manifest_path = base / 'distribution-manifest.json'
            base_manifest = json.loads(base_manifest_path.read_text())
            base_manifest['files']['DEMO-PROMPTS.md'] = digest((base / 'DEMO-PROMPTS.md').read_bytes())
            base_manifest_path.write_bytes(encoded(base_manifest))
            build_setup(bridge, skill, base, root / 'output', kit, NODE)
            distribution = root / 'output-distribution'
            self.assertFalse((distribution / 'DEMO-PROMPTS.md').exists())
            self.assertFalse((distribution / 'claude').exists())
            adapter_root = Path(__file__).resolve().parents[3] / 'packaging/reference-installer'
            for filename in INSTALLER_ADAPTERS:
                self.assertEqual((distribution / filename).read_bytes(),
                                 (adapter_root / filename).read_bytes())

    def test_cache_allows_application_version_change_but_rejects_dependency_input_changes(self):
        data = b'verified unchanged dependency'
        integrity = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
        entry = {'version': '1.0.0', 'integrity': integrity}
        root = {'name': '@kontex/thorvision-framelab', 'version': '0.2.0',
                'dependencies': {'example': '1.0.0'}}
        old = {'package/dependency-lock.json': encoded({'packages': {'': root, 'node_modules/example': entry}})}
        files = {'dependencies/cache.tgz': data, 'dependencies/manifest.json': encoded({'packages': [
            {'package': 'example', **entry, 'cacheFile': 'cache.tgz'}]})}
        updated = dict(root, version='0.2.4')
        new = {'package/dependency-lock.json': encoded({'packages': {'': updated, 'node_modules/example': entry}})}
        self.assertEqual(verify_cache(files, old, new), 1)
        updated['dependencies'] = {'example': '2.0.0'}
        new['package/dependency-lock.json'] = encoded({'packages': {'': updated, 'node_modules/example': entry}})
        with self.assertRaisesRegex(ValueError, 'dependency lock changed'):
            verify_cache(files, old, new)
        damaged = dict(files, **{'dependencies/cache.tgz': b'changed dependency bytes'})
        with self.assertRaisesRegex(ValueError, 'tarball integrity mismatch'):
            verify_cache(damaged, old, old)
        with self.assertRaisesRegex(ValueError, 'tarball integrity mismatch'):
            verify_cache(damaged, None, new)
        self.assertEqual(verify_cache(files, None, new), 1)

    def test_demo_build_replaces_stale_reference_prompt_document_with_plain_requests(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root, demo=True)
            build_setup(bridge, skill, base, root / 'output', kit, NODE, demo_dir=root / 'demo assets')
            for folder in (root / 'output', root / 'output-distribution'):
                guide = (folder / 'DEMO-PROMPTS.md').read_text()
                self.assertNotIn('restore_demo_recipe', guide)
                for _, request in DEMO_REQUESTS.values():
                    self.assertIn(request, guide)
            for path in (root / 'demo assets/recipes').rglob('*'):
                if path.is_file():
                    exported = root / 'output-distribution/sources/demo-assets/recipes' / path.relative_to(root / 'demo assets/recipes')
                    self.assertEqual(exported.read_bytes(), path.read_bytes())

    def test_cache_preserves_legitimate_repeated_nested_lock_entries(self):
        data = b'same dependency at two lock paths'
        integrity = 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode()
        entry = {'version': '1.0.0', 'integrity': integrity}
        lock = encoded({'packages': {'': {}, 'node_modules/example': entry, 'node_modules/parent/node_modules/example': entry}})
        cache_entry = {'package': 'example', **entry, 'cacheFile': 'cache.tgz'}
        files = {'dependencies/cache.tgz': data, 'dependencies/manifest.json': encoded({'packages': [cache_entry, cache_entry]})}
        members = {'package/dependency-lock.json': lock}
        self.assertEqual(verify_cache(files, members, members), 2)

    def test_exports_current_runtime_source_lock_and_setup_launchers(self):
        with tempfile.TemporaryDirectory(prefix='FrameLab exporter ') as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            result = build_setup(bridge, skill, base, root / 'new handoff', kit, NODE, True)
            payload = root / 'new handoff/payload/FrameLab'
            guide = (payload / 'USE-FRAMELAB.md').read_text(encoding='utf-8')
            self.assertIn('TIME-SYNC.md', guide)
            self.assertTrue((payload / 'TIME-SYNC.md').is_file())
            adapter_root = Path(__file__).resolve().parents[3] / 'packaging/reference-installer'
            if adapter_root.is_dir():
                helper = Path('platform/windows/Enable-DeviceNtp.ps1')
                self.assertEqual((payload / helper).read_bytes(), (adapter_root / helper).read_bytes())
            self.assertIn('ThorVision Desktop', guide)
            self.assertIn('FrameLab tools', guide)
            self.assertNotIn('browser', guide.lower())
            self.assertIn('Claude Code', guide)
            self.assertIn('$thorvision-framelab', guide)
            self.assertEqual((payload / 'sources/agent-bridge/src/gateway.ts').read_bytes(), b'current source')
            self.assertFalse((payload / 'sources/agent-bridge/control-ui').exists(), 'no web panel source is exported')
            self.assertEqual((payload / 'sources/agent-bridge/package-lock.json').read_bytes(), b'{"lockfileVersion":3}')
            self.assertEqual((payload / 'skills/thorvision-framelab/SKILL.md').read_bytes(), b'new authoring skill')
            manifest = json.loads((payload / 'distribution-manifest.json').read_bytes())
            self.assertEqual(manifest['claudeIntegration'], 'standalone')
            self.assertNotIn('claudeModVersion', manifest)
            self.assertEqual(manifest['developerBuild']['qualification']['windowsX64'], 'pending')
            self.assertEqual(manifest['developerBuild']['offlineCache']['entries'], 1)
            self.assertEqual(json.loads((payload / 'verification/current-build.json').read_bytes())['installation'], 'pending')
            self.assertEqual(len(list((payload / 'verification/historical').rglob('windows.json'))), 1)
            self.assertNotEqual(result['runtimeArchiveSha256'], json.loads((base / 'runtime-kit/release-manifest.json').read_bytes())['sha256'])
            handoff = json.loads((root / 'new handoff/handoff-manifest.json').read_bytes())
            for name in LAUNCHERS:
                self.assertEqual(handoff['files'][name], digest((root / 'new handoff' / name).read_bytes()))
            with zipfile.ZipFile(root / 'new handoff.zip') as archive:
                mac_launcher = archive.getinfo('new handoff/FrameLab Setup.command')
                self.assertEqual(mac_launcher.create_system, 3)
                self.assertEqual(stat.S_IMODE(mac_launcher.external_attr >> 16), 0o755)

    def test_rebuilding_from_an_exported_kit_keeps_earlier_reports_one_level_deep(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            build_setup(bridge, skill, base, root / 'first', kit, NODE)
            build_setup(bridge, skill, root / 'first-distribution', root / 'second', kit, NODE)
            verification = root / 'second-distribution/verification'
            reports = [p.relative_to(verification).as_posix() for p in verification.rglob('*') if p.is_file()]
            self.assertEqual([name for name in reports if name.split('/').count('historical') > 1], [])
            self.assertEqual(len(list(verification.glob('historical/*/windows.json'))), 1)
            self.assertEqual(len(list(verification.glob('historical/*/developer-build.json'))), 1)

    def test_records_the_order_of_earlier_kits_newest_first(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            build_setup(bridge, skill, base, root / 'first', kit, NODE)
            build_setup(bridge, skill, root / 'first-distribution', root / 'second', kit, NODE)
            build_setup(bridge, skill, root / 'second-distribution', root / 'third', kit, NODE)
            verification = root / 'third-distribution/verification'
            current = json.loads((verification / 'current-build.json').read_bytes())
            chain = current.get('historicalChain')
            self.assertEqual(sorted(chain or []), sorted(p.name for p in (verification / 'historical').iterdir()))
            self.assertEqual(len(chain), 3)
            self.assertEqual(current['historicalReports'], 'historical/' + chain[0])
            previous = json.loads((verification / 'historical' / chain[0] / 'current-build.json').read_bytes())
            self.assertEqual(previous['historicalChain'], chain[1:])
            self.assertTrue((verification / 'historical' / chain[2] / 'windows.json').is_file())

    def test_rejects_changed_base_before_creating_output(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            (base / 'install-framelab.mjs').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError, 'missing or changed'):
                build_setup(bridge, skill, base, root / 'output', kit, NODE)
            self.assertFalse((root / 'output').exists())

    def test_rejects_changed_production_lock_instead_of_reusing_stale_cache(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root, new_dependency_version='2.0.0')
            with self.assertRaisesRegex(ValueError, 'dependency lock changed'):
                build_setup(bridge, skill, base, root / 'output', kit, NODE)
            self.assertFalse((root / 'output-distribution').exists())

    def test_rejects_prebuilt_kit_after_source_changes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge, skill, base, kit = fixture(root)
            (bridge / 'src/gateway.ts').write_bytes(b'changed after build')
            with self.assertRaisesRegex(ValueError, 'not built from the current source'):
                build_setup(bridge, skill, base, root / 'output', kit, NODE)


class HistoryTests(unittest.TestCase):
    NEW, OLDER, OLDEST = 'c' * 16, 'b' * 16, 'a' * 16

    def test_nested_history_from_older_kits_is_hoisted_in_nesting_order(self):
        result = flatten_history({
            'verification/windows.json': b'reference',
            'verification/historical/' + self.OLDER + '/windows.json': b'older',
            'verification/historical/' + self.OLDER + '/historical/' + self.OLDEST + '/reports/mac.json': b'oldest',
        }, self.NEW)
        self.assertEqual(result, ({
            'verification/historical/' + self.NEW + '/windows.json': b'reference',
            'verification/historical/' + self.OLDER + '/windows.json': b'older',
            'verification/historical/' + self.OLDEST + '/reports/mac.json': b'oldest',
        }, [self.NEW, self.OLDER, self.OLDEST]))

    def test_flat_history_keeps_the_order_recorded_by_the_base_kit(self):
        result = flatten_history({
            'verification/current-build.json': encoded({'historicalChain': [self.OLDER, self.OLDEST]}),
            'verification/historical/' + self.OLDEST + '/mac.json': b'oldest',
            'verification/historical/' + self.OLDER + '/windows.json': b'older',
        }, self.NEW)
        self.assertEqual(result[1], [self.NEW, self.OLDER, self.OLDEST])

    def test_conflicting_reports_for_one_earlier_kit_are_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Conflicting historical'):
            flatten_history({
                'verification/historical/' + self.OLDER + '/windows.json': b'one',
                'verification/historical/' + self.OLDEST + '/historical/' + self.OLDER + '/windows.json': b'another',
            }, self.NEW)


if __name__ == '__main__':
    unittest.main()
