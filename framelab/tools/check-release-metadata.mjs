import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const json = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const plan = json('release-plan.json');
const bridge = json('agent-bridge/package.json');
const runtime = json('agent-bridge/deployment/runtime/package.json');
const plugin = json('agent-bridge/plugins/thorvision-framelab/.claude-plugin/plugin.json');
assert.equal(bridge.name, plan.developmentPackage);
assert.equal(runtime.name, plan.runtimePackage);
assert.equal(plugin.name, plan.claudePlugin);
for (const [name, item] of Object.entries({ bridge, runtime, plugin }))
  assert.equal(item.version, plan.version, `${name} version differs from release-plan.json`);
for (const [path, pkg] of [['agent-bridge/package-lock.json', bridge], ['agent-bridge/deployment/runtime/npm-shrinkwrap.json', runtime]]) {
  const lock = json(path);
  assert.equal(lock.name, pkg.name, path);
  assert.equal(lock.version, plan.version, path);
  assert.equal(lock.packages[''].version, plan.version, path);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies, path);
}
const marketplace = json('agent-bridge/plugins/.claude-plugin/marketplace.json');
assert.equal(marketplace.plugins.find(item => item.name === plan.claudePlugin)?.version, plan.version);
const recipe = json('agent-bridge/deployment/stack.recipe.json');
assert.equal(recipe.runtime.package, plan.runtimePackage);
assert.equal(recipe.runtime.version, plan.version);
const mcp = readFileSync(new URL('agent-bridge/src/tools/server.ts', root), 'utf8');
assert.ok(mcp.includes(`name: 'thorvision-framelab', version: '${plan.version}'`), 'MCP advertised version differs');
const adapter = readFileSync(new URL('agent-bridge/src/adapters/claude.ts', root), 'utf8');
assert.ok(adapter.includes(`thorvision-framelab-bridge/${plan.version}`), 'Claude bridge identity version differs');
// Every evidence record named by the release plan must stay at its recorded path.
const records = [];
(function collect(value) {
  if (typeof value === 'string' && value.startsWith('provenance/')) records.push(value);
  else if (value && typeof value === 'object') Object.values(value).forEach(collect);
})(plan);
for (const path of records) assert.ok(existsSync(new URL(path, root)), `release-plan.json names a missing record: ${path}`);
const current = plan.currentPcDevelopmentBuild;
assert.match(current.setupArchiveSha256, /^[0-9a-f]{64}$/, 'current setup archive SHA-256');
assert.equal(json(current.qualificationRecord).runtimeArchiveSha256, current.runtimeArchiveSha256,
  'current qualification record names a different runtime archive');
console.log(JSON.stringify({ ok: true, workspace: fileURLToPath(root), product: plan.product, version: plan.version,
  runtimePackage: runtime.name, claudePlugin: plugin.name, status: plan.status,
  currentPcDevelopmentBuild: current.name, evidenceRecordsChecked: records.length,
  scope: 'Source metadata consistency only; no artifact build, installation or platform qualification.' }, null, 2));
