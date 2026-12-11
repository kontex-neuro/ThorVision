#!/usr/bin/env python3
"""Build a new installable FrameLab setup ZIP from this checkout in one step.

This wrapper resolves the verified reference kit recorded in release-plan.json,
selects its inner payload/FrameLab distribution (installer, portable Claude
bootstrap, offline production dependency cache), and hands it to the maintained
exporter (build_setup.py). It adds no installer logic of its own.
"""
import argparse
import json
import shutil
import sys
import tarfile
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from build_setup import build_setup
from collect_setup import digest, inspect_distribution, load_files, safe_name, verify_hashes

ROOT = Path(__file__).resolve().parents[3]
PAYLOAD = 'payload/FrameLab/'


def read_plan(root=ROOT):
    plan = json.loads((root / 'release-plan.json').read_text(encoding='utf-8'))
    current = plan.get('currentPcDevelopmentBuild')
    if not isinstance(current, dict) or not current.get('setupArchive') or not current.get('setupArchiveSha256'):
        raise ValueError('release-plan.json has no currentPcDevelopmentBuild setup archive and SHA-256')
    return plan, current


def reference_payload(files):
    """Return the distribution files from an outer handoff or a bare distribution."""
    matches = [n for n in files if PurePosixPath(n).name == 'distribution-manifest.json']
    if len(matches) != 1:
        raise ValueError('Expected exactly one distribution-manifest.json in the reference package')
    prefix = matches[0][:-len('distribution-manifest.json')]
    if all(n.startswith(prefix) for n in files):
        return {n[len(prefix):]: b for n, b in files.items()}
    # Outer user handoff: guides beside payload/FrameLab. Verify its own manifest, then select the payload.
    if not prefix.endswith(PAYLOAD):
        raise ValueError('The reference contains files outside its distribution root and is not a FrameLab handoff')
    outer = prefix[:-len(PAYLOAD)]
    if any(not n.startswith(outer) for n in files):
        raise ValueError('The reference handoff has files outside its top-level folder')
    handoff = {n[len(outer):]: b for n, b in files.items()}
    if 'handoff-manifest.json' in handoff:
        record = json.loads(handoff['handoff-manifest.json'])
        if record.get('schema') != 'thorvision.agent-setup-handoff/1':
            raise ValueError('Unsupported handoff manifest')
        expected = record.get('files')
        verify_hashes(handoff, expected, 'handoff-manifest.json')
        if set(handoff) != set(expected) | {'handoff-manifest.json'}:
            raise ValueError('Unlisted files in the reference handoff')
    return {n[len(prefix):]: b for n, b in files.items() if n.startswith(prefix)}


def load_reference(path, trusted_sha=None):
    """Load and verify a reference ZIP or folder. Returns (distribution files, zip SHA-256 or None)."""
    path = Path(path)
    if not path.exists():
        raise ValueError(f'Reference package not found: {path}. See "Get the reference package" in README.md.')
    if trusted_sha and not path.is_file():
        raise ValueError('--reference-sha256 requires a ZIP file')
    sha = digest(path.read_bytes()) if path.is_file() else None
    if sha is not None and trusted_sha and sha != trusted_sha.lower():
        raise ValueError(f'Reference package SHA-256 {sha} does not match the trusted value {trusted_sha.lower()}')
    files = reference_payload(load_files(path))
    inspect_distribution(files)
    return files, sha


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--reference', type=Path,
                        help='Reference setup ZIP or folder (default: currentPcDevelopmentBuild.setupArchive in release-plan.json)')
    parser.add_argument('--reference-sha256', help='Trusted SHA-256 for a --reference ZIP other than the recorded one')
    parser.add_argument('--name', help='Output name (default: FrameLab-Agent-VERSION-build-UTCSTAMP)')
    parser.add_argument('--output-dir', type=Path, default=ROOT / 'dist',
                        help='Folder for the new package (default: dist/ at the repository root; must be outside agent-bridge)')
    parser.add_argument('--offline-cache', type=Path, help='Passed to build_setup.py when the production dependency lock changed')
    parser.add_argument('--runtime-kit', type=Path, help='Passed to build_setup.py to export an already built deploy kit')
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    args = parser.parse_args(argv)
    try:
        plan, current = read_plan()
        recorded = (ROOT / current['setupArchive']).resolve()
        reference = (args.reference or recorded).resolve()
        if args.reference_sha256:
            trusted = args.reference_sha256
        elif reference == recorded or reference.is_file():
            # A ZIP must match the recorded digest unless another trusted digest was supplied.
            trusted = current['setupArchiveSha256']
        else:
            trusted = None  # An extracted folder: its distribution manifest is checked; the caller vouches for its origin.
        files, reference_sha = load_reference(reference, trusted)
        name = args.name or f"FrameLab-Agent-{plan['version']}-build-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"
        if '/' in safe_name(name):
            raise ValueError('--name must be a plain folder name')
        output_dir = args.output_dir.resolve()
        output = output_dir / name
        if name + '.zip' == Path(current['setupArchive']).name:
            raise ValueError('Choose a name distinct from the recorded reference ZIP')
        output_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='fl-') as temp:
            base = Path(temp) / 'FrameLab'
            for relative, data in files.items():
                target = base / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            result = build_setup(ROOT / 'agent-bridge', ROOT / 'skills/thorvision-framelab', base, output,
                                 runtime_kit=args.runtime_kit, node=args.node, make_zip=True,
                                 offline_cache=args.offline_cache)
        archive = output.with_name(output.name + '.zip')
        sha = digest(archive.read_bytes())
        record = {'schema': 'thorvision.framelab-root-build/1', 'createdAt': datetime.now(timezone.utc).isoformat(),
                  'version': plan['version'], 'setupArchive': archive.name, 'setupArchiveSha256': sha,
                  'runtimeArchiveSha256': result['runtimeArchiveSha256'],
                  'reference': {'name': reference.name, 'sha256': reference_sha,
                                'recordedBuild': current.get('name') if reference_sha == current['setupArchiveSha256'] else None},
                  'qualification': 'pending'}
        Path(str(output) + '.build.json').write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8')
        print(json.dumps({**record, 'zip': str(archive), 'handoff': str(output), 'distribution': result['distribution'],
                          'install': f'Extract {archive.name} and open FrameLab Setup.cmd (Windows) or '
                                     'FrameLab Setup.command (macOS).'},
                         indent=2))
    except (ValueError, OSError, KeyError, zipfile.BadZipFile, tarfile.TarError) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    sys.exit(main())
