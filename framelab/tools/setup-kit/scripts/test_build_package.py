import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from build_package import ROOT, load_reference, read_plan, reference_payload
from collect_setup import digest


def handoff_manifest(files):
    return json.dumps({'schema': 'thorvision.agent-setup-handoff/1', 'files': {n: digest(b) for n, b in files.items()}}).encode()


class ReferencePayloadTest(unittest.TestCase):
    def test_selects_payload_from_outer_handoff(self):
        inner = {'payload/FrameLab/distribution-manifest.json': b'{}', 'payload/FrameLab/install-framelab.mjs': b'x',
                 'START-HERE.md': b'guide'}
        files = {'Kit/' + n: b for n, b in inner.items()}
        files['Kit/handoff-manifest.json'] = handoff_manifest(inner)
        self.assertEqual(reference_payload(files), {'distribution-manifest.json': b'{}', 'install-framelab.mjs': b'x'})

    def test_accepts_bare_distribution(self):
        files = {'FrameLab/distribution-manifest.json': b'{}', 'FrameLab/dependencies/manifest.json': b'{}'}
        self.assertEqual(set(reference_payload(files)), {'distribution-manifest.json', 'dependencies/manifest.json'})

    def test_rejects_changed_outer_handoff(self):
        inner = {'payload/FrameLab/distribution-manifest.json': b'{}', 'START-HERE.md': b'guide'}
        files = {'Kit/' + n: b for n, b in inner.items()}
        files['Kit/handoff-manifest.json'] = handoff_manifest(inner)
        files['Kit/START-HERE.md'] = b'edited'
        with self.assertRaises(ValueError):
            reference_payload(files)

    def test_rejects_foreign_layout(self):
        with self.assertRaises(ValueError):
            reference_payload({'a/distribution-manifest.json': b'{}', 'b/other.txt': b''})

    def test_rejects_unlisted_outer_file(self):
        inner = {'payload/FrameLab/distribution-manifest.json': b'{}', 'START-HERE.md': b'guide'}
        files = {'Kit/' + n: b for n, b in inner.items()}
        files['Kit/handoff-manifest.json'] = handoff_manifest(inner)
        files['Kit/extra.txt'] = b'unlisted'
        with self.assertRaisesRegex(ValueError, 'Unlisted'):
            reference_payload(files)

    def test_rejects_untrusted_zip_digest(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'ref.zip'
            with zipfile.ZipFile(path, 'w') as archive:
                archive.writestr('FrameLab/distribution-manifest.json', '{}')
            with self.assertRaisesRegex(ValueError, 'does not match'):
                load_reference(path, '0' * 64)

    def test_missing_reference_points_to_readme(self):
        with self.assertRaisesRegex(ValueError, 'README'):
            load_reference(Path(tempfile.gettempdir()) / 'framelab-missing-reference.zip', None)

    def test_a_folder_cannot_satisfy_a_zip_digest(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, 'requires a ZIP'):
                load_reference(Path(temp), '0' * 64)


class PlanTest(unittest.TestCase):
    def test_current_build_is_recorded(self):
        plan, current = read_plan(ROOT)
        self.assertEqual(plan['version'], '0.1.2')
        self.assertRegex(current['setupArchiveSha256'], '^[0-9a-f]{64}$')
        self.assertTrue((ROOT / current['qualificationRecord']).is_file())
        self.assertTrue(Path(current['runtimeArchive']).parent.name.endswith(current['runtimeArchiveSha256'][:12]))


if __name__ == '__main__':
    unittest.main()
