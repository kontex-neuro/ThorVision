import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isIP } from 'node:net';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { bundleRoot, sha256, verifyBundle } from './verify-bundle.mjs';

const pretty = value => JSON.stringify(value, null, 2) + '\n';
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const usage = 'node install-framelab.mjs --agent codex|opencode|gemini|claude --workspace ABSOLUTE_FOLDER --device-url http://CURRENT_PRIVATE_IPV4:8000/framelab [--claude-mode mod|skill] [--claude-scope local|project|user] [--check-device]';

function options(args) {
  const result = {};
  const booleans = new Set(['check-device', 'replace-skill', 'help']);
  const allowed = new Set([...booleans, 'agent', 'workspace', 'device-url', 'claude-mode', 'claude-scope', 'home', 'prefix', 'claude', 'claude-config-dir']);
  for (let index = 0; index < args.length; index++) {
    const key = args[index].replace(/^--/, '');
    if (!args[index].startsWith('--') || !allowed.has(key)) throw new Error(`Unknown option: ${args[index]}\n${usage}`);
    if (booleans.has(key)) result[key] = true;
    else {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
      result[key] = args[++index];
    }
  }
  return result;
}

function deviceAddress(value) {
  const url = new URL(value);
  const octets = url.hostname.split('.').map(Number);
  const local = isIP(url.hostname) === 4 && (octets[0] === 127 || octets[0] === 10 ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 169 && octets[1] === 254));
  if (!local || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !['/framelab', '/analytics'].includes(url.pathname)) {
    throw new Error('Use the current private IPv4 camera API ending in /framelab. Ask the device administrator for its address.');
  }
  return url.href.replace(/\/$/, '');
}

function run(script, args, settings = {}) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', windowsHide: true, ...settings });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Installation stopped at ${script.split(/[\\/]/).pop()}. Review the error above; completed runtime files remain available for retry.`);
}

function verifyDependencies(prefix, runtime) {
  const lock = readJson(join(runtime, 'dependency-lock.json'));
  let checked = 0;
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name) continue;
    const candidates = [join(prefix, name, 'package.json'), join(runtime, name, 'package.json')];
    const path = candidates.find(candidate => existsSync(candidate));
    if (!path || readJson(path).version !== entry.version) throw new Error(`Installed dependency differs from the release lock: ${name}`);
    checked++;
  }
  return checked;
}

function files(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error(`Unexpected skill link: ${name}`);
    return entry.isDirectory() ? files(root, name) : [name];
  });
}

function installClaudeSkills(runtime, workspace, previous, replace) {
  const writes = [];
  for (const name of ['thorvision-framelab', 'thorvision-analytics']) {
    const source = join(runtime, 'skills', name);
    for (const file of files(source)) {
      const target = join(workspace, '.claude', 'skills', name, file);
      const contents = readFileSync(join(source, file));
      if (existsSync(target) && sha256(readFileSync(target)) !== sha256(contents)) {
        const owned = previous.skillFiles?.[target] === sha256(readFileSync(target));
        if (!owned && !replace) throw new Error(`A custom skill exists at ${target}. Review it before choosing --replace-skill.`);
      }
      writes.push({ target, contents });
    }
  }
  const hashes = {};
  for (const { target, contents } of writes) {
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target) && sha256(readFileSync(target)) !== sha256(contents)) copyFileSync(target, `${target}.before-framelab-${Date.now()}.bak`);
    if (!existsSync(target) || sha256(readFileSync(target)) !== sha256(contents)) writeFileSync(target, contents);
    hashes[target] = sha256(contents);
  }
  return hashes;
}

try {
  const flags = options(process.argv.slice(2));
  if (flags.help) { console.log(usage); process.exit(0); }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Install Node.js 22 or newer with npm, then retry.');
  if (!['codex', 'opencode', 'gemini', 'claude'].includes(flags.agent)) throw new Error(usage);
  if (!flags.workspace || !isAbsolute(flags.workspace)) throw new Error('Choose an absolute, writable project folder for --workspace.');
  const workspace = resolve(flags.workspace);
  const deviceUrl = deviceAddress(flags['device-url']);
  const mode = flags['claude-mode'] || 'mod';
  if (!['mod', 'skill'].includes(mode)) throw new Error('--claude-mode must be mod or skill.');
  if (flags.agent !== 'claude' && flags['claude-mode']) throw new Error('--claude-mode applies only to --agent claude.');
  const claudeScope = flags['claude-scope'] || 'local';
  if (!['local', 'project', 'user'].includes(claudeScope)) throw new Error('Choose --claude-scope local, project or user.');
  if (flags['claude-scope'] && (flags.agent !== 'claude' || mode !== 'mod')) throw new Error('--claude-scope applies only to the Claude mod route.');
  const distribution = verifyBundle();
  const kit = join(bundleRoot, 'runtime-kit');
  const release = readJson(join(kit, 'release-manifest.json'));
  const home = resolve(flags.home || homedir());
  const prefix = resolve(flags.prefix || join(home, '.thorvision', 'runtimes', release.sha256.slice(0, 16)));
  const runtime = join(prefix, 'node_modules', '@kontex', 'thorvision-framelab');
  const cli = join(runtime, 'bin', 'thorvision-framelab.mjs');
  const receiptPath = join(workspace, '.thorvision', 'framelab-distribution.json');
  const previous = existsSync(receiptPath) ? readJson(receiptPath) : {};
  if (flags.agent === 'claude' && mode === 'skill' && existsSync(join(workspace, '.thorvision', 'claude-mod-install.json'))) {
    throw new Error('This workspace has a Claude mod installation record. Use the existing mod, choose a new workspace, or review its removal before installing standalone Claude skills.');
  }
  if (previous.agent === 'claude' && previous.claudeMode && previous.claudeMode !== mode && flags.agent === 'claude') {
    throw new Error('This workspace uses another Claude mode. Use a new workspace, or review and remove the existing registration before changing modes.');
  }

  console.log('1/4 Verify the release and install the runtime from bundled dependencies.');
  const cache = join(home, '.thorvision', 'npm-cache', release.sha256.slice(0, 16));
  mkdirSync(cache, { recursive: true });
  cpSync(join(bundleRoot, 'dependencies', '_cacache'), join(cache, '_cacache'), { recursive: true });
  const npmrc = join(cache, 'installation.npmrc');
  writeFileSync(npmrc, 'offline=true\nignore-scripts=true\naudit=false\nfund=false\nupdate-notifier=false\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_(cache|offline|userconfig|ignore_scripts|audit|fund|update_notifier)$/i.test(key)));
  Object.assign(env, { npm_config_cache: cache, npm_config_offline: 'true', npm_config_userconfig: npmrc, npm_config_ignore_scripts: 'true', npm_config_update_notifier: 'false' });
  run(join(kit, 'install.mjs'), ['--artifact', join(kit, release.artifact), '--sha256', release.sha256, '--prefix', prefix], { env });
  const dependenciesChecked = verifyDependencies(prefix, runtime);
  const { validateDeviceUrl } = await import(pathToFileURL(join(runtime, 'dist', 'device-url.js')).href);
  validateDeviceUrl(deviceUrl);

  console.log('2/4 Connect the selected agent to this workspace.');
  let skillFiles = {};
  if (flags.agent === 'claude' && mode === 'mod') {
    const args = ['--runtime', runtime, '--workspace', workspace, '--device-url', deviceUrl, '--scope', claudeScope];
    if (flags.claude) args.push('--claude', flags.claude);
    if (flags['claude-config-dir'] || flags.home) args.push('--config-dir', flags['claude-config-dir'] || join(home, '.claude'));
    run(join(bundleRoot, 'claude', 'install-claude-mod.mjs'), args);
  } else {
    run(cli, ['setup', '--agent', flags.agent, '--workspace', workspace, '--device-url', deviceUrl, '--home', home,
      ...(flags['replace-skill'] ? ['--replace-skill'] : [])]);
    if (flags.agent === 'claude') skillFiles = installClaudeSkills(runtime, workspace, previous, flags['replace-skill']);
  }

  console.log('3/4 Check the MCP connection, SDK and local control panel.');
  run(cli, ['doctor', '--workspace', workspace, '--device-url', deviceUrl, '--json', ...(flags['check-device'] ? [] : ['--offline'])]);
  const receipt = { schema: 'thorvision.framelab-installation/1', distributionVersion: distribution.version,
    agent: flags.agent, ...(flags.agent === 'claude' ? { claudeMode: mode, ...(mode === 'mod' ? { claudeScope } : {}) } : {}), workspace, deviceUrl,
    runtime, runtimeArtifactSha256: release.sha256, dependenciesChecked, skillFiles,
    checks: { local: 'passed', device: flags['check-device'] ? 'passed' : 'not-checked', provider: 'not-checked' } };
  mkdirSync(dirname(receiptPath), { recursive: true });
  if (existsSync(receiptPath) && readFileSync(receiptPath, 'utf8') !== pretty(receipt)) copyFileSync(receiptPath, `${receiptPath}.before-framelab-${Date.now()}.bak`);
  writeFileSync(receiptPath, pretty(receipt));
  console.log('4/4 Local setup passed. Restart your agent in this workspace and sign in with your own provider.');
  console.log(flags.agent === 'claude' ? mode === 'mod' ? 'Use /start-framelab to begin, /framelab to reopen, and /close-framelab to close. Direct I/O uses /framelab:digital-io.' : 'Invoke /thorvision-framelab followed by your camera-processing request.'
    : flags.agent === 'codex' ? 'Invoke $thorvision-framelab followed by your camera-processing request.' : 'Ask: Use the thorvision-framelab skill to prepare my camera-processing experiment.');
  console.log(`Workspace: ${workspace}\nDevice: ${flags['check-device'] ? 'read-only connection checks passed' : 'not checked; add --check-device with the current device URL'}\nProvider login and live camera processing are not tested by this installer.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
