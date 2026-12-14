# P1 report: installer, setup kit, Claude mod and docs follow ThorVision Desktop

Branch `worker/installer-desktop-1`. Commits, oldest first:

| Commit | Subject |
| --- | --- |
| 7bc5286 | Claude mod: drop the camera pane; /framelab shows the panel in ThorVision Desktop |
| 1c6c6c8 | Installer: no device address; --check-desktop asks the runtime doctor about ThorVision Desktop |
| 1a182e3 | Setup kit: guides point to ThorVision Desktop; no address, no web panel sources |
| 9c3d0db | Docs: the FrameLab panel and controls are in ThorVision Desktop |
| 969b57b | Bridge: drop the unused jpeg-js dependency |

## Files deleted

- `agent-bridge/plugins/thorvision-framelab/hooks/native-workspace.js`, `camera-panel.js`, `analysis-panel.js`, `prompt-binding.js` (the pane and its prompt binding; all of them needed the removed control server)
- `agent-bridge/plugins/thorvision-framelab/tests/grid.test.ts` (tested the deleted camera grid)

`hooks/hooks.json` still lists only `register.js`, which remains.

## Files changed

Claude mod (`agent-bridge/plugins/thorvision-framelab/`):
- `hooks/register.js` rewritten. It keeps the fallback `/framelab` registration (now "Show the FrameLab panel in ThorVision Desktop"). `/framelab` calls `open_control_panel` and answers in chat, with link and token redaction. It also keeps the authoring, demo and digital-I/O turn guidance. Removed: the pane, every HTTP call (`authoring/begin` and `authoring/finish` on the control server), connection and token handling, and the connection check before digital-I/O turns. The guidance text now points to ThorVision Desktop.
- `tests/control.test.ts` rewritten for the remaining behaviour.
- `README.md`, `DESIGN.md`, `PRODUCT.md`, `skills/authoring-guide/SKILL.md`, `skills/digital-io/references/digital-io.md` updated.
- `.mcp.json` and `.claude-plugin/plugin.json` needed no change (B1 had already removed `device_url`). `brand.js` and `start-mcp.mjs` are kept. `brand.js` is no longer imported by anything.

Installer (`packaging/reference-installer/`):
- `install-framelab.mjs` changes:
  - Removed: `DEFAULT_DEVICE_URL`, address validation (`deviceAddress`), the import of `dist/device-url.js`, the address in receipts, and `--device-url` passed to the runtime's `setup` and `doctor`.
  - `--device-url` now fails with: "FrameLab no longer needs a device address: ThorVision Desktop connects to the device."
  - `--check-device` is replaced by `--check-desktop`; the old name is still accepted as an alias. It runs the runtime's `doctor` without `--offline`, which asks for the device capabilities through ThorVision Desktop's gateway. The result is recorded as `checks.desktop`: `reachable`, `not-reachable` or `not-checked`.
  - An unreachable Desktop is reported, but local setup still passes. Failed local checks still stop the installation.
- `standalone-scope.mjs`:
  - Removed `legacyPluginDeviceUrl`.
  - New registrations carry no address. The workspace record and runtime history drop `deviceUrl` (`withoutAddress`).
  - Old registrations written with an address are still recognised as FrameLab's own, so upgrades keep working: `LEGACY_ADDRESS_OPTION`, `legacyUserOwnership`, `priorEntries`.
- `check-install.mjs`: no address. It uses `--check-desktop`, with `--check-device` still accepted.
- `claude/install-claude-mod.mjs`:
  - Removed: `--device-url`, which is now refused with the same sentence, the `device_url` config argument, the address in receipts, and the `dist/device-url.js` import.
  - Recorded previous receipts and inputs drop their address. An old mod's unconfigured `device_url` option is tolerated.
  - The next-step text now points to ThorVision Desktop.
- `claude/framelab-skill.md`: the bare `/framelab` fallback skill now brings the panel forward in ThorVision Desktop instead of offering a browser link.
- Tests:
  - Updated: `test/helpers.mjs`, `alias-skill`, `close-skill`, `claude-mod-upgrade`, `codex-scope`, `legacy-plugin`, `legacy-skills`, `managed-upgrade`, `single-command`, `standalone-scope`.
  - New tests cover the refusal sentence, `--check-desktop` reachable and not reachable, the `--check-device` alias, and `check-install --check-desktop`. Other tests now assert that recorded addresses are dropped on upgrade from candidate 2 receipts, legacy plugin options, old pinned Codex registrations and old workspace records.
  - The test runtime for frozen candidate 2 bundles drops the address its old installer passes, because the current runtime CLI refuses it.

Setup kit (`tools/setup-kit/`):
- `SKILL.md` and `references/collection.md` updated.
- Guide templates updated: `assets/guide/*`, `assets/distribution/{AI-INSTALL,START-HERE,USE-FRAMELAB,TIME-SYNC}.md`, and `assets/guide-legacy/*` (address lines only).
- `scripts/build_setup.py`: no longer snapshots or checks `control-ui` or `prompt-binding.js`. Its source fingerprint now matches `deployment/build.mjs` (src plus deployment). The publisher note was updated.
- `scripts/collect_setup.py`: compares `src/gateway.ts` and `src/tools/server.ts` instead of the removed control files. The demo and assessment wording was updated.
- `scripts/test_build_setup.py` and `tests/launcher.test.mjs` (comment only) updated.

Bridge and docs:
- `agent-bridge/README.md`, `PRODUCT.md`, `DESIGN.md` (kept as design history with a note), `deployment/MATERIALS.md`, `deployment/stack.recipe.json` (note text), `scripts/start-claude-control.ps1`, and `plugins/thorvision-control/skills/migrate/SKILL.md`.
- `framelab/README.md`, `docs/SETUP.md` and `docs/USING.md`.
- `agent-bridge/package.json` and `package-lock.json`: `jpeg-js` removed. Nothing imports it.

## Test counts

| Suite | Before | After |
| --- | --- | --- |
| Installer and setup-kit node tests (`node --test packaging/reference-installer/test/*.test.mjs packaging/reference-installer/claude/test/*.test.mjs packaging/reference-installer/claude/*.test.mjs tools/setup-kit/tests/*.test.mjs`) | 77 tests: 72 pass, 4 fail, 1 skipped | 79 tests: 78 pass, 0 fail, 1 skipped |
| Setup-kit Python (`python -m unittest discover -s tools/setup-kit/scripts -p "test_*.py"`) | 30 OK | 30 OK |
| `python -m unittest discover -s packaging/installers -p "test_*.py"` | not run | 19 OK (1 skipped) |
| `agent-bridge`: `npx tsc -p .`, `npm test` | brief says 100 passing | **not run** (see below) |
| `agent-bridge`: `npm run test:standalone` | brief says 21 passing | **not run**. Running `node --test deployment/test/*.test.mjs` directly gives 5 pass and 16 fail, all with "Cannot find module .release-build/package/bin/thorvision-framelab.mjs": no built runtime exists in this worktree. |

The four baseline failures came from the frozen candidate 2 installs passing `--device-url` to the current runtime CLI, which refuses it.

## Remaining grep hits

Command: `git grep -n -i -e "device-url" -e "device_url" -e "control-ui" -e "control-server" -e "THORVISION_FRAMELAB_URL" -- framelab ":!…fixtures" ":!framelab/provenance" ":!framelab/docs/history"`

Refusal of the old option or environment, and tests of that refusal. These were finished in B1 and are unchanged unless marked:
- `agent-bridge/README.md:10`, `agent-bridge/deployment/README.md:94`, `agent-bridge/deployment/runtime/README.md:20`, `skills/thorvision-framelab/references/setup.md:47`: docs stating that the option and variables are refused.
- `agent-bridge/deployment/reproduce.mjs:14`, `deployment/runtime/bin/thorvision-framelab.mjs:18,51`, `src/gateway.ts:12`, `src/main.ts`, `src/tools/server.ts`: refusal code.
- `src/test/bridge.test.ts`, `src/test/tools.test.ts`, `deployment/test/packaged.test.mjs:124,332,336`: refusal tests.
- `packaging/reference-installer/standalone-scope.mjs:14` and `claude/install-claude-mod.mjs:34` (this package): the constant used to refuse `--device-url`.
- `test/standalone-scope.test.mjs:104` and `test/codex-scope.test.mjs:114` (this package): refusal tests.

Reading legacy state, kept so upgrades keep working (the brief requires this). These are not refusal lines:
- `deployment/runtime/bin/thorvision-framelab.mjs:58` (B1): drops `deviceUrl` from an old record.
- `standalone-scope.mjs:14` (the same constant) also lets an old registration that carries the address be recognised as FrameLab's own.
- `claude/install-claude-mod.mjs:38,147`: drops an old receipt's or plugin's address, and tolerates an old mod's unconfigured `device_url` option.
- `scripts/start-claude-control.ps1:21,26` (B1): clears leftover address variables before starting Claude.

Tests that build legacy state or assert that the address is gone:
- `deployment/test/packaged.test.mjs:40,250,272,365` (B1).
- `test/claude-mod-upgrade.test.mjs:36,79,263`, `test/close-skill.test.mjs:9`, `test/codex-scope.test.mjs:28,32,111`, `test/helpers.mjs:53,67,140`, `test/legacy-plugin.test.mjs:18,72`, `test/managed-upgrade.test.mjs:20,30,59`, `tools/setup-kit/tests/launcher.test.mjs:26` (legacy plugin options).
- `tools/setup-kit/scripts/test_build_setup.py:188` asserts that no `control-ui` source is exported.

Several of these legacy-state lines are more than the brief's "only refusal lines and their tests". I kept them because the brief also requires that old receipts, registrations and plugin settings carrying an address still upgrade.

## Not done or uncertain

- **Bridge build and tests were not run.** This worktree has no `agent-bridge/node_modules`, and this unattended session denied `npx --no-install tsc -p .` and `npm install`, which need approval. So `npx tsc -p .`, `npm test` and `npm run test:standalone` were not verified. The bridge `src/` is unchanged by this package. The bridge-side changes are:
  - the mod's `register.js`, syntax-checked with `node --check`;
  - `package.json` and `package-lock.json`;
  - a note string in `deployment/stack.recipe.json`, which is still valid JSON.
- **The lock file was edited by hand.** `npm install --package-lock-only` was blocked, so I removed the root `jpeg-js` entry and `node_modules/jpeg-js` from `package-lock.json`. No other package depends on it. It should be confirmed with `npm install --package-lock-only` (expected: no further change).
- **The runtime still lists `jpeg-js`.** `deployment/runtime/package.json` and `npm-shrinkwrap.json` (the standalone runtime's production lock) were left alone because the brief names only `agent-bridge/package.json`. Removing it there would change the production lock, and the setup-kit exporter would then require a refreshed offline cache.
- **The Claude mod tests were not run.** `tests/control.test.ts` uses `claude-code/testing` (`claude plugin test`), which is not available here.
- **Some mod behaviour was removed.** The editing lock (`authoring/begin` and `authoring/finish`) is gone because it lived in the removed control server. So is the connection check before digital-I/O turns, which called `open_control_panel` and would now bring Desktop's panel forward on every I/O message. The MCP tools now report "ThorVision Desktop is not running" themselves.
- **Rollback to an old mod.** `--restore-previous` of a pre-Desktop Claude mod that declared `device_url` no longer passes an address. Whether that old mod then works depends on what Claude Code kept for it (`--keep-data`).
- **Legacy-kit guides still describe the old product.** `tools/setup-kit/assets/guide-legacy/*` is used only when repackaging archived native-mod kits. Its address lines were removed, but it still mentions the old WebUI, sidebar and `--check-device`, because those kits install that old product.
- **Released history was not edited.** `docs/CHANGELOG.md` (`v0.1.2`) still says `/thorvision-framelab` opens the camera workspace in the side panel or browser.
- **Desktop UI wording is inferred.** It is based on the brief's names ("FrameLab panel" beside the camera settings, "FrameLab tools" dialog). Exact button names in ThorVision Desktop were not checked, because `thorvision/` is out of scope.
- `TIME-SYNC.md` now says the time diagnostics come from the agent's `get_control_status` (its readiness section) instead of the browser panel.
