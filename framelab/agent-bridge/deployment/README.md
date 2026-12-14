# Reproduce the ThorVision FrameLab environment

This is the maintained deployment recipe for the currently tested Node.js MCP. A release kit installs an independent, versioned native-agent runtime with its SDK reference and portable skill. It reuses the existing implementation; it does not port MCP to Python. The MCP reaches the device only through ThorVision Desktop: start Desktop and connect the device there. The FrameLab panel is in Desktop; no WebUI is shipped. PC Python is not a requirement. The camera device executes Python callbacks.

The current source candidate is **0.1.2, local and unpublished**. Its new runtime archive and complete setup have not been built or qualified. Read `../../docs/SETUP.md` for Windows and macOS setup and the qualification matrix. Historical verification applies only to the exact earlier archive it names. Source review, clean builds and native platform qualification remain pending before publication.

## Install from a developer-supplied release kit

Prerequisites: Node.js 22+ with npm, the selected native agent, ThorVision Desktop connected to the device, and a writable project folder. npm needs internet or a populated package cache to install the locked production dependencies. The recipe does not install or sign in to a provider. No device SSH credentials are involved.

The developer supplies a `deploy-kit-VERSION-HASH/` folder (or an archive of it). Obtain it from the chosen trusted release location and retain its SHA-256/release provenance. In that folder run the following on Windows PowerShell or macOS Terminal, substituting your own workspace and device API:

```sh
node reproduce.mjs --agent opencode --workspace "/absolute/path/to/experiment"
```

For Windows use an absolute workspace such as `C:/Users/you/Documents/ThorVision/experiment`. Quotes handle spaces; no JavaScript `-e` or shell-specific line continuation is used. The shared deployment recipe and Node scripts are the same on both systems. Native macOS execution is pending qualification.

This entry point:

1. Checks the kit's installer-file hashes and the runtime archive SHA-256.
2. Installs its shrinkwrapped production dependencies into a new content-addressed `~/.thorvision/runtimes/HASH/` prefix, with lifecycle scripts disabled. It rechecks an already-installed version's shipped files before reuse.
3. Generates the selected host's **workspace** MCP registration and `.thorvision/workspace.json` pointing to the installed package, never to a source checkout.
4. Installs the bundled `thorvision-framelab` skill and thin `thorvision-analytics` compatibility entry point into `~/.agents/skills`. Codex also gets project `.codex/skills` copies. Unchanged, previously managed skill files can upgrade with backups. A different unmanaged skill stops setup; after review, `--replace-skill` backs it up before replacement.
5. Runs an offline doctor: actual MCP handshake/list tools and SDK contract read. This does not establish device availability, account login or model behavior.

Use `--prefix /another/versioned/runtime` to choose the installation directory. `--home /isolated/test/home` is available for setup tests. `--check-device` adds read-only device capability/state requests through the running ThorVision Desktop; it never prepares, applies, stops or deletes analytics. Setup preserves unrelated JSON settings and simple Codex MCP tables. Existing JSONC, conflicting FrameLab/ThorVision entries or ambiguous inline/root TOML declarations require review and manual merging. A restart/trust confirmation may be required before the host discovers newly registered tools.

Next, start the selected agent **in the configured workspace**, sign in with its own authorized account and select a model. OpenCode uses `/connect` and `/models`; Grok through Copilot is selected within OpenCode, not by this installer. Gemini/Codex workspace trust and Claude project MCP approval are host-owned steps. Configuration generation is not qualification of live prompts on every host.

Prompt:

> Use thorvision-framelab. Draw a moving green rectangle using the bundled SDK and show me the tested preview. I will review and confirm Run in ThorVision Desktop.

Run, Stop and Delete are confirmed by the user in ThorVision Desktop. Run changes the selected camera's active analysis. Fixture tests establish execution compatibility, not model accuracy. Dependency reuse, fresh download through the PC proxy and live activation are separate observable verification results.

## Build a release kit from source

Canonical repositories are ThorVision and ai-skills. Check out the intended versions and place them side by side, or explicitly select the skill directory. From `ThorVision/agent-bridge`:

```sh
npm ci
npm run pack:standalone -- --skill-dir /path/to/ai-skills/thorvision-framelab
```

The standalone build invokes TypeScript for only the MCP import graph. It does not generate the Codex protocol or compile desktop adapters. The main checkout's development dependencies are needed only for building/testing, not for installing a release kit. `deployment/runtime/npm-shrinkwrap.json` fixes the standalone production dependency graph, including transitive integrity values. Recreate that lock deliberately and requalify before upgrading it.

Outputs:

```text
release-artifacts/
  kontex-thorvision-framelab-0.1.2.tgz
  kontex-thorvision-framelab-0.1.2.tgz.sha256
  release-manifest.json
  deploy-kit-0.1.2-HASH/
    reproduce.mjs, install.mjs, npm.mjs
    runtime .tgz + checksum + release-manifest.json
    stack.recipe.json + these deployment documents
```

The archive contains compiled MCP modules, sdk-snapshot, CLI, skill, LICENSE, recipe and release.json. npm consumes the package's `npm-shrinkwrap.json` during installation; the shipped `dependency-lock.json` preserves an immutable audit copy. Runtime file verification covers **shipped application assets**, not every installed node_modules file. npm's lockfile/integrity checks govern dependency installation; offline doctor checks that the resulting MCP actually starts.

`release.json` records source HEAD, dirty flags, source-input/skill tree hashes, SDK identity and per-file hashes. It records uncommitted candidate sources honestly; HEAD alone is not the version of dirty files. Commit/pin the reviewed recipe/runtime/skill revisions before making a public or internal supported release. Build/test on a clean release checkout and retain the platform verification report with the artifact.

## Diagnose or upgrade an installed runtime

Use the CLI path printed by the installer:

```sh
node /installed/runtime/node_modules/@kontex/thorvision-framelab/bin/thorvision-framelab.mjs doctor --workspace /path/to/experiment --offline --json
node /installed/runtime/node_modules/@kontex/thorvision-framelab/bin/thorvision-framelab.mjs doctor --workspace /path/to/experiment --json
```

Upgrades install into another immutable prefix. Re-run setup to rebind a workspace; the prior installation remains available for rollback. Runtime and workspace data are separate. Never copy provider auth files, recordings, browser session tokens, prepared device venvs or personal agent settings into a release.

## FrameLab compatibility migration

The canonical package is `@kontex/thorvision-framelab` 0.1.2 and its CLI is
`thorvision-framelab`; `thorvision-mcp` remains a shim to the same implementation.
New MCP registrations use `framelab`. The tool names and semantics are unchanged.
Existing `thorvision` registrations can still run the server; do not register
both names for the same workspace.

Setup recognizes old JSON registrations only when the saved
`.thorvision/workspace.json` proves the generated runtime/arguments match, or
when a recorded managed-entry hash matches. It replaces that owned entry with
one `framelab` entry and preserves other servers. Changed or unowned entries
stop setup before any writes. Old and new explicit Codex managed blocks migrate
to one FrameLab block; unrelated simple MCP tables are retained. Every changed
file gets a backup. Setup does not alter global host configurations.

Keep `.thorvision/workspace.json`, its `thorvision.workspace/1` schema, SDK imports,
recording sidecars and data identities. A device address saved by an older setup is
dropped on the next setup. `--device-url`, `THORVISION_FRAMELAB_URL` and
`THORVISION_EXTENSIONS_URL` are refused: the device is reached through ThorVision Desktop. Service migration belongs to the developer; this workstation
setup never restarts it or moves its state.

## Qualification and release boundary

- Windows x64: older source and archive checks are historical. A clean 0.1.2 build, installation, upgrade, MCP/SDK check and live host acceptance remain pending.
- Native macOS arm64/x64: pending. Source portability alone is not a passed installation test.
- Host config generation: OpenCode/Gemini/Claude/Codex fixtures are checked; this does not claim fresh live model runs on all hosts.
- Device: source baseline is recorded in stack.recipe.json; no new device inspection/restart is performed by this curation. See DEVICE-DEPLOYMENT.md.
- Desktop app: separate distribution, required at run time because the MCP reaches the device only through it. Its existing libxvc recipe and companion packaging gaps are not solved by a standalone MCP package.
- Model examples/training data: optional separately versioned assets, outside the core MCP runtime. See MATERIALS.md.

The future CI job should run locked builds, package installation/doctor/configuration tests on Windows and macOS, then publish the exact kit plus checksums/provenance. Storage may be private GitHub Releases or Kontex artifact hosting. A skill may invoke the deterministic setup entry point; it should not improvise build commands. Remote cloud execution, device tunnels/authentication and a Python rewrite are separate work items.

Official host references: [OpenCode MCP](https://opencode.ai/docs/mcp-servers/), [Gemini MCP](https://geminicli.com/docs/tools/mcp-server/), [Codex MCP](https://developers.openai.com/codex/mcp).
