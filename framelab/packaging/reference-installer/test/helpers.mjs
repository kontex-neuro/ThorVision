// Offline fixtures for installer tests: staged bundles, fake runtimes and a fake Claude CLI.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url));
export const installerRoot = resolve(here, '..');
export const projectRoot = resolve(installerRoot, '../..');
export const fakeClaude = join(installerRoot, 'fixtures/fake-claude.mjs');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const pretty = value => JSON.stringify(value, null, 2) + '\n';
export const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
// The packaged runtime CLI whose real `setup` writes Codex/Gemini/OpenCode registrations.
export const runtimeCliSource = join(projectRoot, 'agent-bridge/deployment/runtime/bin/thorvision-framelab.mjs');

export function temp(prefix = 'framelab-installer-') { return mkdtempSync(join(tmpdir(), prefix)); }

export function write(root, files) {
  for (const [name, data] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
}

export function listFiles(root, prefix = '') {
  if (!existsSync(join(root, prefix))) return [];
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, name) : [name];
  });
}

export function treeBytes(root) {
  return Object.fromEntries(listFiles(root).sort().map(name => [name, readFileSync(join(root, name), 'utf8')]));
}

// Native Claude mod marketplace as shipped under payload/FrameLab/claude/marketplace.
export const sidebarSkill = label => `---\nname: sidebar\ndescription: Open the FrameLab sidebar (${label}).\ndisable-model-invocation: true\n---\n\n\`/framelab:sidebar\` fallback (${label}); keep name: sidebar text in the body.\n`;

// SIDEBAR adds skills/sidebar (candidate 5 and later); earlier fixtures ship none.
// ADDRESS adds the address option that candidate 2 declared; current mods take no address.
export function marketplaceFiles(label, close = true, sidebar = false, address = false) {
  const plugin = 'thorvision-framelab/';
  return {
    '.claude-plugin/marketplace.json': pretty({ name: 'thorvision-framelab', owner: { name: 'ThorVision' },
      plugins: [{ name: 'framelab', source: './thorvision-framelab', version: '0.1.0' }] }),
    [plugin + '.claude-plugin/plugin.json']: pretty({ name: 'framelab', version: '0.1.0', userConfig: {
      bridge_dir: { type: 'directory', title: 'FrameLab runtime', description: 'runtime' },
      ...(address ? { device_url: { type: 'string', title: 'Device API', description: 'device' } } : {}),
      workspace: { type: 'directory', title: 'Analytics project', description: 'workspace' } } }),
    [plugin + '.mcp.json']: pretty({ mcpServers: { framelab: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/start-mcp.mjs'] } } }),
    [plugin + 'hooks/start-mcp.mjs']: `// portable bootstrap\n`,
    [plugin + 'hooks/register.js']: `// native hook ${label}\n`,
    [plugin + 'hooks/hooks.json']: pretty({ hooks: {} }),
    [plugin + 'skills/start/SKILL.md']: `---\nname: start-framelab\ndisable-model-invocation: true\n---\nOpen FrameLab (${label}).\n`,
    // Candidate 2 shipped no close skill.
    ...(close ? { [plugin + 'skills/close-framelab/SKILL.md']: `---\nname: close-framelab\ndisable-model-invocation: true\n---\nNative close unavailable (${label}).\n` } : {}),
    ...(sidebar ? { [plugin + 'skills/sidebar/SKILL.md']: sidebarSkill(label) } : {}),
  };
}

// The address check that only the frozen candidate 2 adapters import from a runtime.
const legacyAddressCheck = { 'dist/device-url.js': 'export function validateDeviceUrl(value) { return new URL(value); }\n' };

// Minimal installed runtime accepted by install-claude-mod.mjs (current and candidate 2).
export function fakeRuntime(root, label) {
  write(root, {
    'bin/thorvision-framelab.mjs': `console.log(JSON.stringify({ ok: true, version: '0.1.0', label: ${JSON.stringify(label)} }));\n`,
    'dist/tools/server.js': 'export {};\n',
    ...legacyAddressCheck,
  });
  return root;
}

// Stage only the Claude adapter part of a bundle: claude/{install-claude-mod,startup-skill}.mjs + marketplace.
// Candidate 2 adapters are the exact shipped files; only their process spawn is adapted so that
// the offline JavaScript CLI fake can be launched on Windows (no other change).
export function claudeBundle(root, label, adapters = 'current', { sidebar = false, singleCommand = false } = {}) {
  const source = adapters === 'candidate2' ? join(installerRoot, 'fixtures/candidate2/claude') : join(installerRoot, 'claude');
  mkdirSync(join(root, 'claude'), { recursive: true });
  for (const name of ['install-claude-mod.mjs', 'startup-skill.mjs']) {
    let text = readFileSync(join(source, name), 'utf8');
    if (adapters === 'candidate2' && name === 'install-claude-mod.mjs') {
      const original = 'spawnSync(claude, args, {';
      if (!text.includes(original)) throw new Error('candidate2 fixture changed');
      text = text.replace(original, 'spawnSync(process.execPath, [claude, ...args], {');
    }
    writeFileSync(join(root, 'claude', name), text);
  }
  // The current claude/startup-skill.mjs re-exports the shipped root module.
  if (adapters !== 'candidate2') cpSync(join(installerRoot, 'legacy-skills.mjs'), join(root, 'legacy-skills.mjs'));
  const marketplace = marketplaceFiles(label, adapters !== 'candidate2', sidebar, adapters === 'candidate2');
  if (singleCommand) {
    const plugin = 'thorvision-framelab/skills/';
    for (const name of ['start', 'sidebar', 'close-framelab']) delete marketplace[plugin + name + '/SKILL.md'];
    for (const name of ['authoring-guide', 'digital-io'])
      marketplace[plugin + name + '/SKILL.md'] = `---\nname: ${name}\nuser-invocable: false\n---\nAgent guidance.\n`;
    marketplace['framelab-skill.md'] = readFileSync(join(installerRoot, 'claude/framelab-skill.md'));
  }
  write(join(root, 'claude/marketplace'), marketplace);
  return root;
}

export function node(script, args, env = {}, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, cwd,
    env: { ...process.env, ...env } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function calls(configDir) {
  const path = join(configDir, 'fake-calls.log');
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
}

export const mutating = list => list.filter(args => args[0] === 'plugin' && (['install', 'uninstall', 'enable', 'disable', 'update'].includes(args[1])
  || (args[1] === 'marketplace' && ['add', 'remove'].includes(args[2]))));

// ---------- complete root bundles for install-framelab.mjs ----------

// The runtime's doctor without an MCP SDK, ThorVision Desktop or device. Local checks pass; without
// --offline, FAKE_DESKTOP=absent answers as the runtime does when ThorVision Desktop is not running.
const fakeDoctor = label => `if (process.argv[2] === 'doctor') {
  const offline = process.argv.includes('--offline'), absent = !offline && process.env.FAKE_DESKTOP === 'absent';
  const checks = [{ name: 'release-files', ok: true }, { name: 'mcp-tools', ok: true }, { name: 'sdk-contract', ok: true },
    ...(offline ? [{ name: 'device-api', skipped: true }] : absent ? [] : [{ name: 'device-api', ok: true }])];
  console.log(JSON.stringify({ ok: !absent, checks, label: ${JSON.stringify(label)}, args: process.argv.slice(3),
    ...(absent ? { error: 'ThorVision Desktop is not running. Start ThorVision Desktop and connect the device there, then try again.' } : {}) }));
  if (absent) process.exitCode = 1;
}`;

// A runtime package whose `setup` is the real packaged runtime CLI and whose `doctor` is fakeDoctor.
// LEGACY stands in for a candidate 2 runtime, which accepted the address its installer passes; the
// current CLI refuses it, so the wrapper drops it.
function runtimePackage(label, skills, legacy) {
  const realCli = readFileSync(runtimeCliSource);
  const dropAddress = legacy ? `const at = process.argv.indexOf('--device-url');\nif (at > 0) process.argv.splice(at, 2);\n` : '';
  const files = {
    'package.json': pretty({ name: '@kontex/thorvision-framelab', version: '0.1.0' }),
    'dependency-lock.json': pretty({ packages: { '': { version: '0.1.0' } } }),
    'bin/runtime-cli.mjs': realCli,
    'bin/thorvision-framelab.mjs': `import { main } from './runtime-cli.mjs';\n${dropAddress}${fakeDoctor(label)}\nelse await main();\n`,
    'dist/tools/server.js': 'export {};\n',
    ...(legacy ? legacyAddressCheck : {}),
    ...Object.fromEntries(Object.entries(skills).map(([name, text]) => [`skills/${name}`, text])),
  };
  const fileHashes = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, sha256(data)]));
  const release = { schema: 'thorvision.mcp-release/1', version: '0.1.0', source: { dirty: false }, sdk: { sdk_version: '0.1.0', protocol: 1 },
    files: fileHashes, filesSha256: sha256(pretty(fileHashes)) };
  files['release.json'] = pretty(release);
  return files;
}

export function skillsFor(label) {
  return {
    'thorvision-framelab/SKILL.md': `---\nname: thorvision-framelab\n---\nFrameLab authoring (${label}).\n`,
    'thorvision-analytics/SKILL.md': `---\nname: thorvision-analytics\n---\nCompatibility alias (${label}).\n`,
  };
}

const fakeKitInstaller = `import { cpSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const flags = {};
for (let n = 2; n < process.argv.length; n += 2) flags[process.argv[n].slice(2)] = process.argv[n + 1];
const prefix = resolve(flags.prefix);
if (createHash('sha256').update(readFileSync(flags.artifact)).digest('hex') !== flags.sha256) { console.error('sha mismatch'); process.exit(1); }
if (existsSync(prefix)) {
  if (JSON.parse(readFileSync(join(prefix, 'thorvision-install.json'), 'utf8')).artifactSha256 !== flags.sha256) { console.error('The install directory already exists with different contents'); process.exit(1); }
} else {
  cpSync(join(dirname(fileURLToPath(import.meta.url)), 'package'), join(prefix, 'node_modules/@kontex/thorvision-framelab'), { recursive: true });
  writeFileSync(join(prefix, 'thorvision-install.json'), JSON.stringify({ artifactSha256: flags.sha256 }));
}
console.log(JSON.stringify({ installed: true, prefix }));
`;

// A complete staged distribution root (payload/FrameLab equivalent).
export function rootBundle(root, label, adapters = 'current', { sidebar = false } = {}) {
  const pkg = runtimePackage(label, skillsFor(label), adapters === 'candidate2');
  const artifact = `runtime archive ${label}\n`;
  const files = {
    'runtime-kit/install.mjs': fakeKitInstaller,
    'runtime-kit/runtime.tgz': artifact,
    'runtime-kit/release-manifest.json': pretty({ artifact: 'runtime.tgz', sha256: sha256(artifact) }),
    ...Object.fromEntries(Object.entries(pkg).map(([name, data]) => ['runtime-kit/package/' + name, data])),
    'dependencies/_cacache/index': 'offline cache placeholder\n',
  };
  write(root, files);
  claudeBundle(root, label, adapters, { sidebar });
  const adapterRoot = adapters === 'candidate2' ? join(installerRoot, 'fixtures/candidate2') : installerRoot;
  for (const name of ['install-framelab.mjs', 'verify-bundle.mjs']) cpSync(join(adapterRoot, name), join(root, name));
  if (adapters !== 'candidate2') {
    cpSync(join(installerRoot, 'codex'), join(root, 'codex'), { recursive: true });
    cpSync(join(installerRoot, 'check-install.mjs'), join(root, 'check-install.mjs'));
    cpSync(join(installerRoot, 'standalone-scope.mjs'), join(root,'standalone-scope.mjs'));
  }
  const manifest = { schema: 'thorvision.framelab-distribution/1', version: '0.1.0', files: {} };
  for (const name of listFiles(root)) manifest.files[name] = sha256(readFileSync(join(root, name)));
  writeFileSync(join(root, 'distribution-manifest.json'), pretty(manifest));
  return { root, runtimeSha256: sha256(artifact) };
}
