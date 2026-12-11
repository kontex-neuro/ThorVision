import hashlib
import tempfile
import unittest
from pathlib import Path

from release_manifest import build_manifest, changelog_entry

CHANGELOG = '''# Changelog

## [v0.2.0] - 2027-01-15

### Added

- Area zoom.

## [v0.1.0] - 2026-12-08

- First installers.

## [v0x1y0]

- Not version 0.1.0.
'''


class ChangelogTests(unittest.TestCase):
    def test_returns_the_section_for_the_version_without_its_heading(self):
        self.assertEqual(changelog_entry(CHANGELOG, '0.2.0'), '### Added\n\n- Area zoom.')

    def test_stops_at_the_next_version_heading(self):
        self.assertEqual(changelog_entry(CHANGELOG, '0.1.0'), '- First installers.')

    def test_version_dots_match_only_dots(self):
        self.assertEqual(changelog_entry(CHANGELOG.replace('## [v0.1.0] - 2026-12-08', '## [v9.9.9]'), '0.1.0'), '')

    def test_missing_or_empty_section_is_empty(self):
        self.assertEqual(changelog_entry(CHANGELOG, '0.3.0'), '')
        self.assertEqual(changelog_entry('## [v0.3.0]\n\n   \n## [v0.2.0]\n\n- Earlier.\n', '0.3.0'), '')


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.artifact = Path(self.temp.name) / 'FrameLab-Agent-0.1.0-windows-x64.exe'
        self.artifact.write_bytes(b'signed installer bytes')
        self.changelog = Path(self.temp.name) / 'CHANGELOG.md'
        self.changelog.write_text(CHANGELOG, encoding='utf-8')

    def test_dev_manifest_describes_the_artifact_and_has_no_changelog(self):
        manifest = build_manifest('0.1.0', 'windows-x64', 'dev', self.artifact, released_at='2026-12-08T05:00:00Z')
        self.assertEqual(manifest, {
            'version': '0.1.0', 'platform': 'windows-x64', 'environment': 'dev', 'status': 'stable',
            'released_at': '2026-12-08T05:00:00Z',
            'files': [{'name': 'FrameLab-Agent-0.1.0-windows-x64.exe', 'size': 22,
                       'sha256': hashlib.sha256(b'signed installer bytes').hexdigest()}]})

    def test_release_manifest_carries_the_changelog_entry_last(self):
        manifest = build_manifest('0.1.0', 'macos-arm64', 'release', self.artifact, self.changelog)
        self.assertEqual(manifest['changelog'], '- First installers.')
        self.assertEqual(list(manifest), ['version', 'platform', 'environment', 'status', 'released_at', 'files', 'changelog'])
        self.assertRegex(manifest['released_at'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')

    def test_release_without_a_changelog_entry_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'No changelog entry for v0.3.0'):
            build_manifest('0.3.0', 'windows-x64', 'release', self.artifact, self.changelog)
        with self.assertRaisesRegex(ValueError, 'No changelog entry for v0.1.0'):
            build_manifest('0.1.0', 'windows-x64', 'release', self.artifact)

    def test_rejects_values_outside_the_release_layout(self):
        for version, platform, environment in [('0.1', 'windows-x64', 'dev'), ('v0.1.0', 'windows-x64', 'dev'),
                                               ('0.1.0-rc1', 'windows-x64', 'dev'), ('0.1.0', 'Windows x64', 'dev'),
                                               ('0.1.0', 'windows-x64', 'dist')]:
            with self.subTest(version=version, platform=platform, environment=environment):
                with self.assertRaises(ValueError):
                    build_manifest(version, platform, environment, self.artifact)


if __name__ == '__main__':
    unittest.main()
