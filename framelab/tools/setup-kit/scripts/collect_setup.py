#!/usr/bin/env python3
"""Collect an existing FrameLab distribution without executing or changing it."""
import argparse
import hashlib
import io
import json
import re
import stat
import subprocess
import tarfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

MAX_FILES = 10000
MAX_BYTES = 256 * 1024 * 1024
ROOT_FILES = {'AI-INSTALL.md', 'START-HERE.md', 'USE-FRAMELAB.md', 'PUBLISHER-NOTES.md',
              'LICENSE', 'install-framelab.mjs', 'check-install.mjs', 'verify-bundle.mjs',
              'distribution-manifest.json'}
ROOT_DIRS = {'runtime-kit', 'dependencies', 'skills', 'claude', 'sources', 'verification'}
OPTIONAL_ROOT_FILES = {'DEMO-PROMPTS.md', 'TIME-SYNC.md'}
OPTIONAL_PATHS = {'codex/codex-config.mjs', 'platform/windows/Enable-DeviceNtp.ps1'}
COMMON_REQUIRED = ROOT_FILES | {
    'runtime-kit/release-manifest.json', 'runtime-kit/install.mjs', 'runtime-kit/npm.mjs',
    'dependencies/manifest.json', 'skills/thorvision-framelab/SKILL.md',
    'skills/thorvision-analytics/SKILL.md',
}
REQUIRED = COMMON_REQUIRED | {
    'claude/install-claude-mod.mjs',
    'claude/marketplace/.claude-plugin/marketplace.json',
    'claude/marketplace/thorvision-framelab/.claude-plugin/plugin.json',
    'claude/marketplace/thorvision-framelab/hooks/register.js',
    'claude/marketplace/thorvision-framelab/hooks/start-mcp.mjs',
}
STANDALONE_REQUIRED = COMMON_REQUIRED | {'standalone-scope.mjs', 'codex/codex-config.mjs'}
LAUNCHERS = ('FrameLab Setup.cmd', 'FrameLab Setup.command', 'framelab-setup.mjs', 'framelab-setup.html')

DEMO_REQUESTS = {
    'person-detector': ('Person detector', 'Detect people in the camera view. Draw a box around each person and show the current count.'),
    'three-zone-entries': ('Three-zone entries', 'Count people entering the left, centre and right thirds of the camera view. Show the three zones and their entry totals.'),
}


def demo_user_files(catalog):
    options = catalog['options']
    if {item['id'] for item in options} != set(DEMO_REQUESTS) or len(options) != len(DEMO_REQUESTS):
        raise ValueError('Demo edition must include exactly the two frozen recipes')
    files = {}
    document = ['# Choose a FrameLab demo', '',
                'Choose a demo in FrameLab or copy its request into your agent chat. FrameLab loads the saved setup and prepares it automatically. Confirm Run on camera when it is ready.', '']
    for identifier, (label, request) in DEMO_REQUESTS.items():
        files['prompts/' + identifier + '.md'] = ('# ' + label + '\n\n' + request + '\n').encode('utf-8')
        document += ['## ' + label, '', request, '']
    files['DEMO-PROMPTS.md'] = '\n'.join(document).encode('utf-8')
    return files


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_name(value):
    if not isinstance(value, str) or not value or '\\' in value or '\0' in value:
        raise ValueError(f'Invalid package path: {value!r}')
    path = PurePosixPath(value)
    if path.is_absolute() or any(p in ('', '.', '..') or ':' in p for p in value.split('/')):
        raise ValueError(f'Unsafe package path: {value!r}')
    if any(p.endswith(('.', ' ')) or re.fullmatch(r'(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?', p)
           for p in path.parts):
        raise ValueError(f'Path cannot be reproduced on Windows: {value!r}')
    return path.as_posix()


def load_files(source):
    files = {}
    folded = set()
    total = 0

    def add(name, data):
        nonlocal total
        name = safe_name(name)
        if name.casefold() in folded:
            raise ValueError(f'Duplicate or case-colliding path: {name}')
        folded.add(name.casefold())
        files[name] = data
        total += len(data)
        if len(files) > MAX_FILES or total > MAX_BYTES:
            raise ValueError('Package exceeds the collection size limit')

    if source.is_file():
        with zipfile.ZipFile(source) as archive:
            if len(archive.infolist()) > MAX_FILES:
                raise ValueError('Archive has too many entries')
            if sum(i.file_size for i in archive.infolist()) > MAX_BYTES:
                raise ValueError('Archive expands beyond the collection size limit')
            for item in archive.infolist():
                safe_name(item.filename.rstrip('/'))
                mode = item.external_attr >> 16
                if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR)):
                    raise ValueError(f'Unsupported archive entry: {item.filename}')
                if not item.is_dir():
                    add(item.filename, archive.read(item))
    elif source.is_dir():
        for path in sorted(source.rglob('*')):
            if path.is_symlink():
                raise ValueError(f'Package links are not collected: {path.name}')
            if path.is_file():
                if path.stat().st_size + total > MAX_BYTES:
                    raise ValueError('Package exceeds the collection size limit')
                add(path.relative_to(source).as_posix(), path.read_bytes())
    else:
        raise ValueError('Input must be a setup ZIP or extracted distribution folder')
    return files


def package_root(files):
    matches = [name for name in files if PurePosixPath(name).name == 'distribution-manifest.json']
    if len(matches) != 1:
        raise ValueError('Expected exactly one distribution-manifest.json')
    prefix = matches[0][:-len('distribution-manifest.json')]
    if any(not name.startswith(prefix) for name in files):
        raise ValueError('The input contains files outside its distribution root')
    return {name[len(prefix):]: data for name, data in files.items()}


def verify_hashes(files, expected, manifest_name):
    if not isinstance(expected, dict) or not expected:
        raise ValueError(f'Missing file hashes in {manifest_name}')
    for name, value in expected.items():
        safe_name(name)
        if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value):
            raise ValueError(f'Invalid SHA-256 for {name}')
        if name not in files or digest(files[name]) != value:
            raise ValueError(f'File is missing or changed: {name}')


def inspect_distribution(files):
    missing = COMMON_REQUIRED - files.keys()
    if missing:
        raise ValueError(f'Incomplete distribution: {", ".join(sorted(missing))}')
    manifest = json.loads(files['distribution-manifest.json'])
    standalone = manifest.get('claudeIntegration') == 'standalone'
    missing = (STANDALONE_REQUIRED if standalone else REQUIRED) - files.keys()
    if missing:
        raise ValueError(f'Incomplete distribution: {", ".join(sorted(missing))}')
    for name in files:
        parts = PurePosixPath(safe_name(name)).parts
        if ((len(parts) == 1 and name not in ROOT_FILES | OPTIONAL_ROOT_FILES | {'standalone-scope.mjs', 'legacy-skills.mjs'}) or
                (len(parts) > 1 and parts[0] not in ROOT_DIRS and name not in OPTIONAL_PATHS)):
            raise ValueError(f'File is outside the collection allowlist: {name}')
        if standalone and parts[0] == 'claude':
            raise ValueError(f'Standalone distributions cannot include the native Claude mod: {name}')
        if any(p in {'.git', '.env', '.npmrc', 'auth.json', 'credentials.json', 'settings.local.json',
                     'id_rsa', 'id_ed25519', 'recordings'} for p in parts):
            raise ValueError(f'Private workstation material is not collected: {name}')
    if manifest.get('schema') != 'thorvision.framelab-distribution/1':
        raise ValueError('Unsupported distribution schema; inspect its actual installer first')
    verify_hashes(files, manifest.get('files'), 'distribution-manifest.json')
    if set(files) != set(manifest['files']) | {'distribution-manifest.json'}:
        raise ValueError('Unlisted files exist in the distribution')
    release = json.loads(files['runtime-kit/release-manifest.json'])
    artifact = safe_name(release['artifact'])
    if '/' in artifact:
        raise ValueError('Runtime artifact must be a filename within runtime-kit')
    archive = files.get('runtime-kit/' + artifact)
    if archive is None or digest(archive) != release.get('sha256') or digest(archive) != manifest.get('runtimeArchiveSha256'):
        raise ValueError('Runtime archive differs from its release or distribution manifest')
    members = {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
        items = tar.getmembers()
        if len(items) > MAX_FILES or sum(i.size for i in items) > MAX_BYTES:
            raise ValueError('Runtime archive exceeds collection limits')
        for item in items:
            name = safe_name(item.name.rstrip('/'))
            if not (item.isdir() or item.isfile()):
                raise ValueError(f'Runtime archive contains a link or special file: {name}')
            if item.isfile():
                if name in members:
                    raise ValueError(f'Duplicate runtime member: {name}')
                members[name] = tar.extractfile(item).read()
    internal = json.loads(members['package/release.json'])
    internal_files = {name[len('package/'):]: data for name, data in members.items() if name.startswith('package/')}
    verify_hashes(internal_files, internal.get('files'), 'runtime release.json')
    if release.get('release') != internal:
        raise ValueError('Outer runtime metadata differs from its sealed release.json')
    runtime_package = json.loads(members['package/package.json'])
    if runtime_package['version'] != manifest['version']:
        raise ValueError('Distribution version differs from its runtime')
    if not standalone:
        plugin = json.loads(files['claude/marketplace/thorvision-framelab/.claude-plugin/plugin.json'])
        if plugin['version'] != manifest['claudeModVersion']:
            raise ValueError('Distribution version differs from its Claude mod')
    lock = json.loads(members['package/dependency-lock.json'])
    return manifest, release, members, {'lockedDependencyEntries': len(lock.get('packages', {})) - 1,
                                      'runtimeFilesChecked': len(internal['files'])}


def compare_bridge(bridge, files, members):
    if bridge is None:
        return {'status': 'not-compared', 'files': []}
    pairs = {
        'control-ui/app.js': 'package/control-ui/app.js',
        'control-ui/index.html': 'package/control-ui/index.html',
        'src/control.ts': 'sources/agent-bridge/src/control.ts',
        'src/control-server.ts': 'sources/agent-bridge/src/control-server.ts',
        'src/tools/server.ts': 'sources/agent-bridge/src/tools/server.ts',
    }
    legacy_hook = 'claude/marketplace/thorvision-framelab/hooks/register.js'
    if legacy_hook in files:
        pairs['plugins/thorvision-framelab/hooks/register.js'] = legacy_hook
    records = []
    for local, packed in pairs.items():
        path = bridge / local
        packaged = members.get(packed) if packed.startswith('package/') else files.get(packed)
        current = path.read_bytes() if path.is_file() else None
        records.append({'path': local, 'packagedSha256': digest(packaged) if packaged is not None else None,
                        'sourceSha256': digest(current) if current is not None else None,
                        'status': 'unavailable' if packaged is None or current is None else
                        'same' if packaged == current else 'different'})
    def git(args):
        result = subprocess.run(['git', '-C', str(bridge), *args], capture_output=True, text=True, check=False)
        return result.stdout.strip() if result.returncode == 0 else None
    try:
        head, changes = git(['rev-parse', 'HEAD']), git(['status', '--porcelain'])
    except OSError:
        head = changes = None
    return {'status': 'differences-found' if any(r['status'] == 'different' for r in records) else 'selected-files-only',
            'head': head, 'dirty': bool(changes) if changes is not None else None, 'files': records}


def write_handoff(source, output, expected_sha=None, bridge=None, make_zip=False):
    if source.is_symlink():
        raise ValueError('Choose the actual input distribution, not a link')
    source, output = source.resolve(), output.resolve()
    archive_path = output.with_name(output.name + '.zip')
    checksum_path = Path(str(archive_path) + '.sha256')
    if output.exists() or (make_zip and (archive_path.exists() or checksum_path.exists())):
        raise ValueError('Output already exists; choose a new handoff path')
    if source.is_dir() and output.is_relative_to(source):
        raise ValueError('Output must be outside the input distribution')
    source_sha = digest(source.read_bytes()) if source.is_file() else None
    if expected_sha and source_sha != expected_sha.lower():
        raise ValueError('Input archive does not match the separately supplied SHA-256')
    files = package_root(load_files(source))
    manifest, release, members, checks = inspect_distribution(files)
    standalone = manifest.get('claudeIntegration') == 'standalone'
    comparison = compare_bridge(bridge, files, members)
    changed = [r['path'] for r in comparison['files'] if r['status'] == 'different']
    notice = ('This reference package differs from the compared development files. It does not include those source changes. '
              'Use it as the selected archived package, or rebuild and verify a new distribution before claiming the latest behavior.') if changed else (
              'This candidate records a developer source build. Read its developer-build evidence for exact source identities. '
              'Source compilation does not establish a successful installation or native platform qualification.' if manifest.get('developerBuild') else
              'No full source-to-runtime rebuild was performed by this collection. Selected matching files do not establish a complete current-source release.')
    platforms = manifest.get('platforms', {})
    substitutions = {'VERSION': str(manifest['version']), 'RUNTIME_SHA': release['sha256'], 'SOURCE_NOTICE': notice,
                     'WINDOWS': str(platforms.get('windowsX64', 'No native Windows evidence supplied')),
                     'MAC_ARM': str(platforms.get('macosArm64', 'Native validation not supplied')),
                     'MAC_X64': str(platforms.get('macosX64', 'Native validation not supplied'))}
    rendered = {}
    assets = Path(__file__).resolve().parent.parent / 'assets'
    templates = assets / ('guide' if standalone else 'guide-legacy')
    for path in sorted(templates.iterdir()):
        contents = path.read_text(encoding='utf-8')
        for key, value in substitutions.items():
            contents = contents.replace('@' + key + '@', value.replace('|', '\\|') if key in ('WINDOWS', 'MAC_ARM', 'MAC_X64') else value)
        rendered[path.name] = contents.encode('utf-8')
    if standalone:
        rendered.update({name: (assets / 'launcher' / name).read_bytes() for name in LAUNCHERS})
    if release.get('release', {}).get('edition') == 'demo':
        catalog = json.loads(members['package/demos/catalog.json'])
        user_note = '\n## Two demos\n\nChoose Person detector or Three-zone entries in FrameLab, or copy the corresponding request from DEMO-PROMPTS.md or prompts/. FrameLab restores the matching frozen setup, checks the device requirements, and prepares and tests it in the background. Review the result and confirm Run on camera when it is ready. Technical identities and checksums remain in the package manifests.\n'
        agent_note = '\n## Two-demo agent workflow\n\nThe visible requests describe the desired camera behavior only. Confirm get_demo_recipes and restore_demo_recipe are available after host restart. Map each selected demo to its catalog ID, restore its exact frozen recipe through MCP, and compare its package/model/configuration/dependency identities with the manifest. Do not regenerate callbacks from the visible request. Prepare and test the restored candidate, preserve existing work, and leave camera activation to human-reviewed Run.\n'
        rendered['START-HERE.md'] += user_note.encode('utf-8')
        rendered['AI-INSTALL.md'] += agent_note.encode('utf-8')
        rendered.update(demo_user_files(catalog))
        for identifier in DEMO_REQUESTS:
            if 'package/demos/prompts/' + identifier + '.md' not in members:
                raise ValueError('Runtime demo prompt is missing: ' + identifier)
        rendered['AGENT-PROMPT.txt'] += b'\nThis is the two-demo edition. After setup, read DEMO-PROMPTS.md and let me choose Person detector or Three-zone entries. Restore the frozen recipe through MCP; do not regenerate it.\n'
    claude_info = ('Claude Code integration: standalone MCP and skills' if standalone
                   else f"Claude mod version: {manifest['claudeModVersion']}")
    assessment = ['# Package assessment', '', f"Selected distribution: {source.name}",
                  f"Runtime version: {manifest['version']}", claude_info,
                  f"Runtime archive SHA-256: {release['sha256']}", '',
                  f"All {len(manifest['files'])} declared payload file hashes passed.",
                  f"The runtime archive and {checks['runtimeFilesChecked']} sealed runtime file hashes passed.",
                  '', notice, '', '## Selected source comparison', '']
    assessment += [f"- `{r['path']}`: {r['status']}." for r in comparison['files']] or ['No source checkout was supplied.']
    assessment += ['', '## Verification limits', '',
                   'The original verification reports remain unchanged under `payload/FrameLab/verification/`.',
                   'Collection did not execute an installer, discover host tools, contact a device, or test macOS.',
                   'Platform declarations are copied as recorded claims, not independently promoted to passing results.',
                   'The source snapshot is a reference. Check for a development lockfile before promising a locked source rebuild.', '']
    if manifest.get('developerBuild'):
        assessment += ['## Developer build and device compatibility', '',
                       'Read `payload/FrameLab/verification/developer-build.json` for this candidate\'s recorded source build.',
                       'PC MCP, WebUI, and local-server code are included in the runtime. Camera-device server deployment is separate.',
                       'Review required device revisions, SDK or protocol, and capabilities before distributing an API-changing release.',
                       json.dumps(manifest['developerBuild'].get('deviceCompatibility', {'status': 'developer-review-required'})), '']
    rendered['ASSESSMENT.md'] = '\n'.join(assessment).encode('utf-8')
    output.mkdir(parents=True)
    for name, data in files.items():
        target = output / 'payload' / 'FrameLab' / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    for name, data in rendered.items():
        (output / name).parent.mkdir(parents=True, exist_ok=True)
        (output / name).write_bytes(data)
    if standalone:
        (output / 'FrameLab Setup.command').chmod(0o755)
    result = {'schema': 'thorvision.agent-setup-handoff/1', 'createdAt': datetime.now(timezone.utc).isoformat(),
              'input': {'name': source.name, 'sha256': source_sha}, 'runtimeVersion': manifest['version'],
              'runtimeArchiveSha256': release['sha256'],
              'payload': 'payload/FrameLab', 'checks': {'payloadHashes': len(manifest['files']), **checks},
              'sourceComparison': comparison, 'originalPlatformDeclarations': platforms,
              'execution': {'scope': 'collection-only; candidate test results are recorded separately in payload verification',
                            'installer': 'not-run', 'hostDiscovery': 'not-run', 'device': 'not-contacted', 'macos': 'not-tested'},
              'files': {path.relative_to(output).as_posix(): digest(path.read_bytes())
                        for path in sorted(output.rglob('*')) if path.is_file()}}
    if standalone:
        result['claudeIntegration'] = 'standalone'
    else:
        result['claudeModVersion'] = manifest['claudeModVersion']
    if manifest.get('developerBuild'):
        result['developerBuild'] = manifest['developerBuild']
    (output / 'handoff-manifest.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    verify_handoff(output)
    if make_zip:
        with zipfile.ZipFile(archive_path, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for path in sorted(output.rglob('*')):
                if path.is_file():
                    name = path.relative_to(output).as_posix()
                    entry = zipfile.ZipInfo.from_file(path, output.name + '/' + name)
                    if standalone and name == 'FrameLab Setup.command':
                        # Set Unix mode even when the exporter itself runs on Windows.
                        entry.create_system = 3
                        entry.external_attr = (stat.S_IFREG | 0o755) << 16
                    archive.writestr(entry, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        checksum_path.write_bytes((digest(archive_path.read_bytes()) + '  ' + archive_path.name + '\n').encode('utf-8'))
    return result


def verify_handoff(root):
    files = load_files(root)
    record = json.loads(files['handoff-manifest.json'])
    if record.get('schema') != 'thorvision.agent-setup-handoff/1':
        raise ValueError('Unsupported handoff manifest')
    verify_hashes(files, record.get('files'), 'handoff-manifest.json')
    if set(files) != set(record['files']) | {'handoff-manifest.json'}:
        raise ValueError('Unlisted files exist in the generated handoff')
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--compare-bridge', type=Path)
    parser.add_argument('--expected-sha256')
    parser.add_argument('--zip', action='store_true')
    parser.add_argument('--verify', type=Path)
    args = parser.parse_args()
    try:
        if args.verify:
            if args.input or args.output or args.zip or args.compare_bridge or args.expected_sha256:
                parser.error('--verify is a separate read-only mode')
            record = verify_handoff(args.verify)
        else:
            if not args.input or not args.output:
                parser.error('Use --input and --output, or --verify')
            record = write_handoff(args.input, args.output, args.expected_sha256, args.compare_bridge, args.zip)
        print(json.dumps({'ok': True, 'runtimeVersion': record['runtimeVersion'],
                          'filesChecked': len(record['files']), 'sourceComparison': record['sourceComparison']['status']}))
    except (ValueError, OSError, KeyError, tarfile.TarError, zipfile.BadZipFile) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
