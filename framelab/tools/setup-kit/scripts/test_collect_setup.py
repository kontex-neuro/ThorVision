import io
import json
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

from collect_setup import DEMO_REQUESTS, REQUIRED, digest, inspect_distribution, load_files, verify_handoff, write_handoff


def fixture(demo=False):
    files = {name: b'fixture' for name in REQUIRED if name != 'distribution-manifest.json'}
    package = json.dumps({'name': '@kontex/thorvision-framelab', 'version': '0.2.0'}).encode()
    lock = b'{"packages":{"":{},"node_modules/example":{"version":"1.0.0"}}}'
    runtime_files = {'package.json': package, 'dependency-lock.json': lock}
    if demo:
        catalog = {'schema': 'framelab.demo-catalog/1', 'options': [
            {'id': identifier, 'label': label, 'prompt': 'Call restore_demo_recipe with digest ' + 'a' * 64}
            for identifier, (label, _) in DEMO_REQUESTS.items()]}
        runtime_files['demos/catalog.json'] = json.dumps(catalog).encode()
        for identifier in DEMO_REQUESTS:
            runtime_files['demos/prompts/' + identifier + '.md'] = b'Call get_demo_recipes and restore_demo_recipe.'
        files['DEMO-PROMPTS.md'] = b'Call get_demo_recipes and restore_demo_recipe.'
    sealed = {'version': '0.2.0', 'files': {name: digest(contents) for name, contents in runtime_files.items()}}
    if demo:
        sealed['edition'] = 'demo'
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode='w:gz') as archive:
        for name, contents in {**{'package/' + name: contents for name, contents in runtime_files.items()},
                               'package/release.json': json.dumps(sealed).encode()}.items():
            item = tarfile.TarInfo(name)
            item.size = len(contents)
            archive.addfile(item, io.BytesIO(contents))
    runtime = data.getvalue()
    files['runtime-kit/runtime.tgz'] = runtime
    files['runtime-kit/release-manifest.json'] = json.dumps({'artifact': 'runtime.tgz', 'sha256': digest(runtime), 'release': sealed}).encode()
    files['claude/marketplace/thorvision-framelab/.claude-plugin/plugin.json'] = b'{"version":"0.3.1"}'
    files['claude/marketplace/thorvision-framelab/hooks/register.js'] = b'old hook'
    manifest = {'schema': 'thorvision.framelab-distribution/1', 'version': '0.2.0', 'claudeModVersion': '0.3.1',
                'runtimeArchiveSha256': digest(runtime), 'platforms': {'macosArm64': 'native validation pending'},
                'files': {name: digest(contents) for name, contents in files.items()}}
    files['distribution-manifest.json'] = json.dumps(manifest).encode()
    return files


def zipped(path, files):
    with zipfile.ZipFile(path, 'w') as archive:
        for name, data in files.items():
            archive.writestr('FrameLab/' + name, data)


class CollectionTests(unittest.TestCase):
    def test_complete_handoff_preserves_payload_and_does_not_claim_mac_execution(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, output = root / 'setup.zip', root / 'handoff'
            original = fixture()
            zipped(source, original)
            record = write_handoff(source, output, make_zip=True)
            readme = (output / 'README.md').read_text(encoding='utf-8')
            self.assertIn('Read README.md and AI-INSTALL.md', readme)
            self.assertIn('--claude-scope user', readme)
            self.assertIn('--codex-scope both', readme)
            self.assertIn('native Mac qualification', readme)
            self.assertEqual(record['execution']['macos'], 'not-tested')
            self.assertEqual(record['originalPlatformDeclarations']['macosArm64'], 'native validation pending')
            for name, data in original.items():
                self.assertEqual((output / 'payload/FrameLab' / name).read_bytes(), data)
            self.assertEqual(verify_handoff(output)['runtimeArchiveSha256'], record['runtimeArchiveSha256'])
            self.assertTrue((root / 'handoff.zip.sha256').is_file())
            self.assertEqual(digest((root / 'handoff.zip').read_bytes()), (root / 'handoff.zip.sha256').read_text().split()[0])

    def test_changed_payload_is_rejected_before_output_is_created(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            files = fixture()
            files['install-framelab.mjs'] = b'changed'
            zipped(root / 'setup.zip', files)
            with self.assertRaisesRegex(ValueError, 'missing or changed'):
                write_handoff(root / 'setup.zip', root / 'output')
            self.assertFalse((root / 'output').exists())

    def test_unlisted_or_private_files_are_not_collected(self):
        files = fixture()
        files['sources/.env'] = b'example'
        with self.assertRaisesRegex(ValueError, 'Private workstation'):
            inspect_distribution(files)
        del files['sources/.env']
        files['sources/unlisted.txt'] = b'example'
        with self.assertRaisesRegex(ValueError, 'Unlisted files'):
            inspect_distribution(files)

    def test_archive_traversal_and_case_collisions_are_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / 'bad.zip'
            for names in (['FrameLab/../outside'], ['FrameLab/File', 'FrameLab/file']):
                with zipfile.ZipFile(source, 'w') as archive:
                    for name in names:
                        archive.writestr(name, b'content')
                with self.assertRaises(ValueError):
                    load_files(source)
            self.assertFalse((Path(temp) / 'outside').exists())

    def test_input_checksum_and_existing_output_are_preserved(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            zipped(root / 'setup.zip', fixture())
            with self.assertRaisesRegex(ValueError, 'separately supplied'):
                write_handoff(root / 'setup.zip', root / 'output', expected_sha='0' * 64)
            (root / 'output').mkdir()
            (root / 'output/keep.txt').write_text('keep')
            with self.assertRaisesRegex(ValueError, 'already exists'):
                write_handoff(root / 'setup.zip', root / 'output')
            self.assertEqual((root / 'output/keep.txt').read_text(), 'keep')

    def test_source_drift_is_reported_without_overlaying_the_runtime(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            zipped(root / 'setup.zip', fixture())
            bridge = root / 'bridge'
            hook = bridge / 'plugins/thorvision-framelab/hooks/register.js'
            hook.parent.mkdir(parents=True)
            hook.write_bytes(b'new hook')
            record = write_handoff(root / 'setup.zip', root / 'output', bridge=bridge)
            self.assertEqual(record['sourceComparison']['status'], 'differences-found')
            self.assertEqual((root / 'output/payload/FrameLab/claude/marketplace/thorvision-framelab/hooks/register.js').read_bytes(), b'old hook')

    def test_generated_guide_tampering_is_detected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            zipped(root / 'setup.zip', fixture())
            write_handoff(root / 'setup.zip', root / 'output')
            (root / 'output/AI-INSTALL.md').write_text('changed')
            with self.assertRaisesRegex(ValueError, 'missing or changed'):
                verify_handoff(root / 'output')

    def test_demo_requests_are_plain_and_internal_restore_guidance_stays_with_agents(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            original = fixture(demo=True)
            zipped(root / 'setup.zip', original)
            write_handoff(root / 'setup.zip', root / 'output')
            for identifier, (label, request) in DEMO_REQUESTS.items():
                contents = (root / 'output/prompts' / (identifier + '.md')).read_text()
                self.assertEqual(contents, '# ' + label + '\n\n' + request + '\n')
            visible = (root / 'output/DEMO-PROMPTS.md').read_text() + (root / 'output/START-HERE.md').read_text()
            self.assertNotIn('restore_demo_recipe', visible)
            self.assertNotIn('get_demo_recipes', visible)
            self.assertNotIn('a' * 64, visible)
            self.assertIn('restore_demo_recipe', (root / 'output/AI-INSTALL.md').read_text())
            self.assertIn('do not regenerate', (root / 'output/AGENT-PROMPT.txt').read_text())
            for name, contents in original.items():
                self.assertEqual((root / 'output/payload/FrameLab' / name).read_bytes(), contents)
            verify_handoff(root / 'output')


if __name__ == '__main__':
    unittest.main()
