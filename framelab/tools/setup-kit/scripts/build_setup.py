#!/usr/bin/env python3
"""Build current FrameLab PC sources and export a new portable installation kit."""
import argparse
import base64
import hashlib
import io
import json
import shutil
import subprocess
import tarfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from collect_setup import (demo_user_files, digest, inspect_distribution, load_files, package_root,
                           safe_name, verify_hashes, write_handoff)


PROMPT_BINDING = 'plugins/thorvision-framelab/hooks/prompt-binding.js'
INSTALLER_ADAPTERS = ('install-framelab.mjs', 'verify-bundle.mjs', 'check-install.mjs',
                      'standalone-scope.mjs', 'legacy-skills.mjs', 'codex/codex-config.mjs',
                      'platform/windows/Enable-DeviceNtp.ps1')


def encoded(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def tree(root):
    result = {}
    for path in sorted(root.rglob('*')):
        relative = path.relative_to(root)
        if any(p in {'.git', 'node_modules', '__pycache__'} for p in relative.parts) or path.suffix in {'.pyc', '.map'}:
            continue
        if path.is_symlink():
            raise ValueError('Source links are not exported: ' + str(relative))
        if path.is_file():
            result[safe_name(relative.as_posix())] = path.read_bytes()
    return result


def git_identity(root):
    def git(*args):
        try:
            result = subprocess.run(['git', '-C', str(root), *args], capture_output=True, text=True)
            return result.stdout.strip() if result.returncode == 0 else None
        except OSError:
            return None
    head, changes = git('rev-parse', 'HEAD'), git('status', '--porcelain')
    return {'head': head, 'dirty': bool(changes) if changes is not None else None}


def source_fingerprint(bridge, node):
    # Match the maintained builder's ordering and JSON byte representation exactly.
    script = r'''
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=process.argv[1], hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function files(root,prefix=''){return fs.readdirSync(path.join(root,prefix),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en')).flatMap(e=>{
 if(['node_modules','__pycache__','.git'].includes(e.name)||/\.(?:pyc|map)$/.test(e.name))return [];
 const n=prefix?prefix+'/'+e.name:e.name;if(e.isSymbolicLink())throw Error('Source link '+n);return e.isDirectory()?files(root,n):[n];});}
const entries=[...files(path.join(root,'src')).filter(p=>!p.startsWith('protocol/')&&!p.startsWith('test/')).map(p=>'src/'+p),...files(path.join(root,'control-ui')).map(p=>'control-ui/'+p),...files(path.join(root,'deployment')).filter(p=>!p.startsWith('test/')).map(p=>'deployment/'+p)];
const promptBinding='plugins/thorvision-framelab/hooks/prompt-binding.js';
if(fs.existsSync(path.join(root,promptBinding)))entries.unshift(promptBinding);
const value=Object.fromEntries(entries.map(p=>[p,hash(fs.readFileSync(path.join(root,p)))]));
console.log(hash(JSON.stringify(value,null,2)+'\n'));
'''
    result = subprocess.run([node, '-e', script, str(bridge)], capture_output=True, text=True)
    if result.returncode:
        raise ValueError('Cannot fingerprint current build inputs: ' + result.stderr.strip())
    return result.stdout.strip()


def read_runtime(kit):
    files = load_files(kit)
    release = json.loads(files['release-manifest.json'])
    artifact = safe_name(release['artifact'])
    if '/' in artifact or artifact not in files or digest(files[artifact]) != release['sha256']:
        raise ValueError('Fresh runtime archive SHA-256 mismatch')
    verify_hashes(files, release.get('installerFiles'), 'fresh installer files')
    members = {}
    with tarfile.open(fileobj=io.BytesIO(files[artifact]), mode='r:gz') as archive:
        for item in archive:
            name = safe_name(item.name.rstrip('/'))
            if not (item.isfile() or item.isdir()):
                raise ValueError('Fresh runtime contains a link or special file')
            if item.isfile():
                if name in members:
                    raise ValueError('Duplicate runtime file: ' + name)
                members[name] = archive.extractfile(item).read()
    internal = json.loads(members['package/release.json'])
    verify_hashes({n[8:]: b for n, b in members.items() if n.startswith('package/')}, internal['files'], 'fresh runtime files')
    if release['release'] != internal:
        raise ValueError('Fresh runtime release metadata mismatch')
    return files, release, members


def verify_cache(files, old_members, new_members):
    new = json.loads(new_members['package/dependency-lock.json'])
    def dependency_inputs(lock):
        packages = dict(lock.get('packages', {}))
        root = dict(packages.get('', {}))
        root.pop('version', None)
        packages[''] = root
        return packages

    if old_members is not None and dependency_inputs(json.loads(old_members['package/dependency-lock.json'])) != dependency_inputs(new):
        raise ValueError('Production dependency lock changed; supply a refreshed verified offline cache')
    cache = json.loads(files['dependencies/manifest.json'])
    entries = cache.get('packages', [])
    actual = Counter((e['package'], e['version'], e['integrity']) for e in entries)
    expected = Counter()
    for path, entry in new['packages'].items():
        if path:
            expected[(path.rsplit('node_modules/', 1)[-1], entry['version'], entry['integrity'])] += 1
    if actual != expected:
        raise ValueError('Offline cache manifest does not match the production dependency lock')
    for entry in entries:
        name = 'dependencies/' + safe_name(entry['cacheFile'])
        data = files.get(name)
        algorithm, expected_hash = entry['integrity'].split('-', 1)
        if data is None or base64.b64encode(hashlib.new(algorithm, data).digest()).decode() != expected_hash:
            raise ValueError('Offline dependency tarball integrity mismatch: ' + entry['package'])
    return len(entries)


def snapshot(bridge, skill):
    files = {}
    for directory in ['src', 'control-ui', 'sdk-snapshot', 'deployment']:
        for name, data in tree(bridge / directory).items():
            if directory == 'src' and name.startswith('protocol/'):
                continue
            files['sources/agent-bridge/' + directory + '/' + name] = data
    for name in ['package.json', 'package-lock.json', 'tsconfig.json']:
        files['sources/agent-bridge/' + name] = (bridge / name).read_bytes()
    if (bridge / PROMPT_BINDING).is_file():
        files['sources/agent-bridge/' + PROMPT_BINDING] = (bridge / PROMPT_BINDING).read_bytes()
    files['sources/LICENSE'] = (bridge.parent / 'LICENSE').read_bytes()
    for name in ['thorvision-framelab', 'thorvision-analytics']:
        root = skill if name == 'thorvision-framelab' else skill.parent / name
        for relative, data in tree(root).items():
            files['skills/' + name + '/' + relative] = data
            files['sources/ai-skills/' + name + '/' + relative] = data
    return files


def flatten_history(base_verification, historical_id):
    """Keep every earlier kit's reports at verification/historical/<id>/ so paths stop growing per build.

    Returns the relocated files and the earlier kits' identifiers, newest first. Kits exported before
    this layout nested each generation inside the next; their nesting depth supplies the same order.
    """
    try:
        recorded = json.loads(base_verification.get('verification/current-build.json', b'{}')).get('historicalChain')
    except (ValueError, AttributeError):
        recorded = None
    recorded = recorded if isinstance(recorded, list) else []
    files, depths = {}, {}
    for name, data in base_verification.items():
        parts = name.split('/')[1:]
        owner, depth = historical_id, 0
        while len(parts) > 2 and parts[0] == 'historical':
            owner, parts, depth = parts[1], parts[2:], depth + 1
        target = 'verification/historical/' + owner + '/' + '/'.join(parts)
        if files.setdefault(target, data) != data:
            raise ValueError('Conflicting historical verification reports: ' + target)
        depths[owner] = min(depth, depths.get(owner, depth))
    chain = sorted(depths, key=lambda i: (depths[i], recorded.index(i) if i in recorded else len(recorded), i))
    return files, chain


def build_setup(bridge, skill, base, output, runtime_kit=None, node='node', make_zip=False, expected_base_sha=None, demo_dir=None,
                offline_cache=None):
    bridge, skill, base, output = [Path(p).resolve() for p in (bridge, skill, base, output)]
    staged = output.with_name(output.name + '-distribution')
    if any(p.exists() for p in [output, staged, Path(str(output) + '.zip'), Path(str(output) + '.zip.sha256')]):
        raise ValueError('Choose a new output path; existing artifacts are preserved')
    if output.is_relative_to(bridge) or staged.is_relative_to(bridge):
        raise ValueError('Export output must be outside the source checkout')
    base_sha = digest(base.read_bytes()) if base.is_file() else None
    if expected_base_sha and expected_base_sha.lower() != base_sha:
        raise ValueError('Base kit does not match the trusted SHA-256')
    files = package_root(load_files(base))
    manifest, old_release, old_members, _ = inspect_distribution(files)
    node_version = subprocess.run([node, '--version'], capture_output=True, text=True)
    if node_version.returncode or int(node_version.stdout.strip().lstrip('v').split('.')[0]) < 22:
        raise ValueError('Node.js 22 or newer is required for this source build')
    current_sources = snapshot(bridge, skill)
    before = source_fingerprint(bridge, node)
    if runtime_kit is None:
        if not (bridge / 'node_modules/typescript/bin/tsc').is_file():
            raise ValueError('Locked build dependencies are missing; run the reviewed npm ci prerequisite first')
        result = subprocess.run([node, str(bridge / 'deployment/build.mjs'), '--pack', '--skill-dir', str(skill),
                                 *(['--demo-dir', str(Path(demo_dir).resolve())] if demo_dir else [])], cwd=bridge)
        if result.returncode:
            raise ValueError('Current source runtime build failed')
        record = json.loads((bridge / 'release-artifacts/release-manifest.json').read_text(encoding='utf-8'))
        runtime_kit = bridge / 'release-artifacts' / ('deploy-kit-' + record['release']['version'] + '-' + record['sha256'][:12])
    kit, release, members = read_runtime(Path(runtime_kit))
    binding = current_sources.get('sources/agent-bridge/' + PROMPT_BINDING)
    if binding is not None and members.get('package/' + PROMPT_BINDING) != binding:
        raise ValueError('Runtime prompt binding differs from current source')
    if demo_dir:
        for name, data in tree(Path(demo_dir)).items():
            if members.get('package/demos/' + name) != data:
                raise ValueError('Runtime demo assets differ from the selected recipes: ' + name)
    if release['release'].get('source', {}).get('treeSha256') != before:
        raise ValueError('Runtime kit was not built from the current source inputs; rebuild it')
    if before != source_fingerprint(bridge, node) or current_sources != snapshot(bridge, skill):
        raise ValueError('Source changed during export; rerun after the edits finish')
    if offline_cache is not None:
        replacement = tree(Path(offline_cache))
        if 'manifest.json' not in replacement or any(n != 'manifest.json' and not n.startswith(('_cacache/content-v2/', '_cacache/index-v5/')) for n in replacement):
            raise ValueError('Supply an exported offline cache containing only the manifest and npm content/index files')
        files = {n: b for n, b in files.items() if not n.startswith('dependencies/')}
        files.update({'dependencies/' + n: b for n, b in replacement.items()})
    cache_entries = verify_cache(files, old_members if offline_cache is None else None, members)
    for name, data in current_sources.items():
        if name.startswith('skills/') and members.get('package/' + name) != data:
            raise ValueError('Runtime authoring skill differs from current source: ' + name)
    for name, data in tree(bridge / 'control-ui').items():
        if members.get('package/control-ui/' + name) != data:
            raise ValueError('Runtime WebUI differs from current source: ' + name)
    for name, data in tree(bridge / 'sdk-snapshot').items():
        if members.get('package/sdk-snapshot/' + name) != data:
            raise ValueError('Runtime SDK snapshot differs from current source: ' + name)
    base_verification = {n: b for n, b in files.items() if n.startswith('verification/')}
    files = {n: b for n, b in files.items() if not n.startswith(('runtime-kit/', 'sources/', 'skills/', 'verification/', 'claude/'))}
    files.update({'runtime-kit/' + n: b for n, b in kit.items()})
    files.update(current_sources)
    if demo_dir:
        files.update({'sources/demo-assets/' + name: data for name, data in tree(Path(demo_dir)).items()})
    if release['release'].get('edition') == 'demo':
        catalog = json.loads(members['package/demos/catalog.json'])
        files['DEMO-PROMPTS.md'] = demo_user_files(catalog)['DEMO-PROMPTS.md']
    else:
        files.pop('DEMO-PROMPTS.md', None)
    historical_id = (base_sha or digest(encoded(manifest)))[:16]
    history, historical_chain = flatten_history(base_verification, historical_id)
    files.update(history)
    # Reuse the verified dependency cache and ship the maintained standalone installer.
    adapter_root = Path(__file__).resolve().parents[3] / 'packaging/reference-installer'
    adapter_files = {}
    for name in INSTALLER_ADAPTERS:
        path = adapter_root / name
        if not path.is_file() or path.is_symlink():
            raise ValueError('Current installer adapter is missing or linked: ' + name)
        files[name] = path.read_bytes()
        adapter_files[name] = digest(files[name])
    now = datetime.now(timezone.utc).isoformat()
    provenance = {'schema': 'thorvision.developer-build/1', 'createdAt': now,
                  'source': git_identity(bridge), 'sourceInputSha256': before,
                  'skillSource': git_identity(skill), 'runtimeArchiveSha256': release['sha256'],
                  'baseKit': {'name': base.name, 'sha256': base_sha, 'runtimeArchiveSha256': old_release['sha256']},
                  'installerAdapterFiles': adapter_files,
                  'deviceCompatibility': {'status': 'developer-review-required', 'note': 'PC export does not deploy the camera-device API/runtime; record required revision/protocol/capabilities for API changes.'},
                  'offlineCache': {'status': 'reused-exact-lock-and-sri-verified' if offline_cache is None else 'refreshed-lock-and-sri-verified',
                                   'entries': cache_entries},
                  'exportedSourceFiles': {n: digest(b) for n, b in current_sources.items()},
                  'qualification': {'windowsX64': 'pending', 'macosArm64': 'pending', 'macosX64': 'pending', 'hostDiscovery': 'pending', 'device': 'not-contacted'}}
    files['sources/developer-build.json'] = encoded(provenance)
    files['verification/developer-build.json'] = encoded(provenance)
    files['verification/current-build.json'] = encoded({'schema': 'thorvision.build-verification/1', 'runtimeArchiveSha256': release['sha256'], 'sourceBuild': 'passed', 'installation': 'pending', 'hostDiscovery': 'pending', 'device': 'not-contacted', 'nativeMac': 'pending', 'historicalReports': 'historical/' + historical_id, 'historicalChain': historical_chain})
    files['sources/README.md'] = ('# Current standalone FrameLab source\n\nThis snapshot includes the standalone source graph, development package-lock.json, deployment scripts and authoring skills. From agent-bridge run npm ci, then npm run pack:standalone -- --skill-dir ../ai-skills/thorvision-framelab. Source hashes are in developer-build.json.\n').encode()
    public_guides = Path(__file__).resolve().parent.parent / 'assets/distribution'
    for name in ('AI-INSTALL.md', 'START-HERE.md', 'USE-FRAMELAB.md', 'TIME-SYNC.md'):
        files[name] = (public_guides / name).read_bytes()
    files['PUBLISHER-NOTES.md'] = b'# Developer-built candidate\n\nThis distribution was rebuilt from the recorded current PC WebUI/MCP/control-server sources. It does not install camera-device services. Retain checksums and source provenance; qualify the exact new archive before claiming an installation/platform passed. Older reports under verification/historical are historical only. Provider credentials and personal settings are excluded.\n'
    manifest.pop('claudeModVersion', None)
    manifest.update(version=json.loads(members['package/package.json'])['version'], claudeIntegration='standalone',
                    runtimeArchiveSha256=release['sha256'], date=now[:10], releaseStatus='developer-built-candidate', developerBuild=provenance,
                    platforms={'windowsX64': 'new candidate installation pending', 'macosArm64': 'native validation pending', 'macosX64': 'native validation pending'})
    manifest['files'] = {n: digest(b) for n, b in files.items() if n != 'distribution-manifest.json'}
    files['distribution-manifest.json'] = encoded(manifest)
    inspect_distribution(files)
    staged.mkdir(parents=True)
    for name, data in files.items():
        path = staged / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    result = write_handoff(staged, output, bridge=bridge, make_zip=make_zip)
    return {'handoff': str(output), 'distribution': str(staged), 'runtimeArchiveSha256': release['sha256'], 'filesChecked': len(result['files'])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ['bridge', 'skill-dir', 'base-kit', 'output']:
        parser.add_argument('--' + flag, type=Path, required=True)
    parser.add_argument('--runtime-kit', type=Path)
    parser.add_argument('--offline-cache', type=Path, help='Replacement portable npm cache to validate against the new runtime lock')
    parser.add_argument('--demo-dir', type=Path)
    parser.add_argument('--node', default=shutil.which('node') or 'node')
    parser.add_argument('--expected-base-sha256')
    parser.add_argument('--zip', action='store_true')
    args = parser.parse_args()
    try:
        print(json.dumps(build_setup(args.bridge, args.skill_dir, args.base_kit, args.output, args.runtime_kit, args.node, args.zip, args.expected_base_sha256, args.demo_dir, args.offline_cache), indent=2))
    except (ValueError, OSError, KeyError, tarfile.TarError) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
