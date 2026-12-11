#!/usr/bin/env python3
"""Describe an installer for the release bucket.

The bucket follows the Kontex R2 release layout: <dev|dist>/vX.Y.Z/<platform>/ holds the installer
and a manifest.json that names it with its size and SHA-256. A release manifest also carries the
version's entry from docs/CHANGELOG.md; a dev manifest has none.

    release_manifest.py notes --version X.Y.Z
    release_manifest.py manifest --version X.Y.Z --platform windows-x64 --environment dev --artifact FILE --output FILE
"""
import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

CHANGELOG = Path(__file__).resolve().parents[2] / 'docs/CHANGELOG.md'


def changelog_entry(text, version):
    """Return the text under the '## [vX.Y.Z]' heading, up to the next '## ' heading."""
    body, found = [], False
    for line in text.splitlines():
        if found and line.startswith('## '):
            break
        if found:
            body.append(line)
        elif re.match(r'## \[v' + re.escape(version) + r'\]', line):
            found = True
    return '\n'.join(body).strip()


def build_manifest(version, platform, environment, artifact, changelog=None, released_at=None):
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        raise ValueError(f'Version {version!r} is not strict SemVer X.Y.Z')
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]*', platform):
        raise ValueError(f'Platform {platform!r} is not a platform identifier such as windows-x64')
    if environment not in ('release', 'dev'):
        raise ValueError(f'Environment {environment!r} is not release or dev')
    data = Path(artifact).read_bytes()
    manifest = {'version': version, 'platform': platform, 'environment': environment, 'status': 'stable',
                'released_at': released_at or datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                'files': [{'name': Path(artifact).name, 'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}]}
    if environment == 'release':
        entry = changelog_entry(Path(changelog).read_text(encoding='utf-8'), version) if changelog else ''
        if not entry:
            raise ValueError(f'No changelog entry for v{version}; a release needs a "## [v{version}]" section in docs/CHANGELOG.md')
        manifest['changelog'] = entry
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    notes = commands.add_parser('notes', help='Print the changelog entry of a version')
    manifest = commands.add_parser('manifest', help='Write manifest.json for one installer')
    for command in (notes, manifest):
        command.add_argument('--version', required=True)
        command.add_argument('--changelog', type=Path, default=CHANGELOG)
    manifest.add_argument('--platform', required=True)
    manifest.add_argument('--environment', required=True, choices=['release', 'dev'])
    manifest.add_argument('--artifact', type=Path, required=True)
    manifest.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    sys.stdout.reconfigure(encoding='utf-8')  # A changelog may hold characters a Windows console cannot encode.
    try:
        if args.command == 'notes':
            entry = changelog_entry(args.changelog.read_text(encoding='utf-8'), args.version)
            if not entry:
                raise ValueError(f'No changelog entry for v{args.version} in {args.changelog}')
            sys.stdout.write(entry + '\n')
        else:
            record = build_manifest(args.version, args.platform, args.environment, args.artifact, args.changelog)
            text = json.dumps(record, indent=2) + '\n'
            args.output.write_text(text, encoding='utf-8')
            sys.stdout.write(text)
    except (ValueError, OSError) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
