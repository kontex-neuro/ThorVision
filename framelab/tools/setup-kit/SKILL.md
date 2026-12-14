---
name: thorvision-framelab-setup-kit
description: Developer workflow to build and export modified FrameLab MCP and skills as an installable PC setup ZIP with agent guides and verification evidence. Use after FrameLab code changes or when preparing a Windows and macOS distribution for other users.
---

# ThorVision FrameLab setup kits

Use this skill as a developer after changing FrameLab. Build the selected source revision and export a self-contained installation handoff for other users. Include the MCP implementation, matching authoring skills, and setup launchers. The FrameLab panel and every human control are in ThorVision Desktop, which also connects to the device; the kit contains no web panel and asks for no device address. The recipient opens FrameLab Setup for their platform; recipients do not need this developer skill.

This scope excludes building the Qt desktop application (ThorVision Desktop) and provisioning the camera device. The FrameLab tools reach the device only through ThorVision Desktop. It does not need device SSH access or PC Python. The collection script uses Python 3.9 or newer on the publisher's machine only.

## Names and version identity

The canonical developer skill is `thorvision-framelab-setup-kit`. Keep version numbers in release manifests and verification, not in skill names. `framelab-setup-kit` is a compatibility entry point. The current planned package version is recorded in the workspace's `release-plan.json`.

Record the PC runtime and device runtime identities separately from the coding agent version. Claude Code and Codex use the standalone MCP server and portable `thorvision-framelab` skill. Claude Code starts it with `/thorvision-framelab`. Archives from the native Claude mod era keep their original installers and guides.

## Build from current developer sources

Use this mode by default when the user modified code or requests an updated export. Resolve the actual `agent-bridge` checkout, portable `thorvision-framelab` skill and its compatibility sibling, and a complete reference setup kit. Read [the build and collection workflow](references/collection.md).

```text
python scripts/build_setup.py --bridge "ABSOLUTE_AGENT_BRIDGE" --skill-dir "ABSOLUTE_THORVISION_FRAMELAB_SKILL" --base-kit "VERIFIED_DISTRIBUTION_FOLDER" --output "NEW_HANDOFF_FOLDER" --zip
```

In the standalone FrameLab workspace, `python build-package.py` at the repository root performs this step with no required arguments: it verifies the reference ZIP recorded in `release-plan.json` (`currentPcDevelopmentBuild`), selects its `payload/FrameLab`, calls `build_setup.build_setup` with the workspace's `agent-bridge` and `skills/thorvision-framelab`, and writes a new ZIP under `dist/`. Its implementation is `scripts/build_package.py`; it adds no installer logic.

The exporter builds the MCP through the maintained standalone builder. It includes the current installer adapters and portable skills and records source hashes and dirty state. The reference kit supplies the offline dependency cache. It does not supply the new runtime. Reuse that cache only when all dependency inputs match the new runtime lock and every cached tarball passes SRI. An application-only root version change is allowed; for a changed dependency graph, supply the refreshed portable cache with `--offline-cache packaging/offline-dependencies`. The exporter verifies every locked package and tarball before assembly.

Use the extracted distribution root containing `install-framelab.mjs`, for example `payload/FrameLab` inside a previous handoff. A ZIP whose members all share that distribution root also works. An outer handoff ZIP with additional guides outside the payload is not a distribution input; extract it and select its payload folder.

Require the checkout's locked build dependencies. If they are missing, install them using its lockfile before the build. Do not replace unrelated source work or a developer's active environment just to collect files. The standard generated build directories belong to the maintained builder.

Use `--runtime-kit "FRESH_DEPLOY_KIT_FOLDER"` only to export an already built candidate. The exporter must verify it against the selected source and skills. An old runtime archive with a new label is not an updated release.

For a demo edition, add `--demo-dir "VERIFIED_DEMO_ASSETS_FOLDER"`. It must contain `catalog.json` with exactly `person-detector` and `three-zone-entries`, their frozen `thorvision.lab-recipe/1` directories, prompts, and checksum manifests. The demo build includes those assets in the runtime. Agents restore exact recipe bytes with `restore_demo_recipe`, then prepare and test. Running, stopping and switching an analysis are confirmed by the user in ThorVision Desktop. Retain exact model/calibration/configuration/dependency identities and distinguish deterministic counting on identical inputs from live-camera accuracy.

Keep demo requests in ordinary user language: desired detection, overlays, zones and counts. Catalog prompts and `prompts/*.md` must not ask the user to name tools, recipe IDs or digests. The agent guides and native integration own exact frozen-recipe restoration and validation; technical identities stay in manifests. Keep `START-HERE.md` focused on choosing a demo and reviewing its result.

Treat a successful source build, a fresh installation test, actual host discovery, and native platform qualification as separate results. Keep old verification reports as history. Never mark new bytes passed because an older ZIP passed.

## Record server compatibility

PC MCP changes are included in the runtime build. ThorVision Desktop, including its FrameLab panel and gateway, is released separately. Camera-device backend, callback-runtime, or API-design changes have another deployment owner. Inspect the changed contracts and include their required device version, SDK or protocol, capabilities, and migration notes in the release evidence and recipient guide. For example, automatic preview requires a device runtime that supplies raw preview; a PC-only update cannot add that device capability.

Identify the corresponding device source revision or exact patch and the separate deployment artifact when available. State a missing device compatibility review explicitly. Do not bundle a live device environment or deploy it through PC setup. Device deployment is a separate developer operation when requested.

## Inspect a reference or existing package

Inspect the supplied ZIP or extracted kit before running its code. Identify its root installer, runtime archive and dependency lock, offline dependency cache, authoring skills, manifests, and recorded checks. Read [the collection and rebuild workflow](references/collection.md) for the supported layout and source owners.

Version strings alone do not identify a build. Never repair a failed integrity check by changing expected hashes. Record a new manifest only for an intentionally assembled new release, with new verification results.

Collect a complete distribution, not a developer's home folder. Exclude provider credentials, personal host settings, device addresses, tokens, recordings, model training data, and prepared device environments. Retain package licenses and exact locked dependencies. Runtime installation and source rebuilding are different workflows.

## Repackage an existing distribution

Use this mode only when the user wants to preserve an existing distribution or inspect an example. It does not collect changed developer code.

Run the bundled collector against a complete distribution. Use an output path that does not exist. It checks every declared file, the runtime archive and its internal release hashes, then copies the payload unchanged and writes new guides around it.

```text
python scripts/collect_setup.py --input "PATH_TO_SETUP_ZIP_OR_FOLDER" --output "NEW_HANDOFF_FOLDER" --zip
```

To compare the kit with a local `agent-bridge` checkout, add `--compare-bridge "ABSOLUTE_AGENT_BRIDGE_FOLDER"`. This comparison records differences; it does not rebuild the runtime or certify all source files. Use `--expected-sha256 DIGEST` when a trusted archive checksum was supplied separately.

The output includes `README.md` with a copyable recipient prompt, `START-HERE.md`, `AI-INSTALL.md`, `PLATFORMS.md`, `AGENT-PROMPT.txt`, `ASSESSMENT.md`, `handoff-manifest.json`, and the original files under `payload/FrameLab/`. `--zip` also writes an archive and its checksum beside the output folder. Standalone handoffs include Windows and macOS launchers and use the same scope choices for Claude Code and Codex. The collector neither installs software nor contacts a device.

Inspect `ASSESSMENT.md` and the generated guides. For a different installer schema or changed command flags, update the collector and guide templates against the actual maintained installer before proceeding. Do not guess flags or relabel an incomplete source snapshot as a complete release.

## Make the recipient workflow concrete

The setup launcher verifies prerequisites, then asks the user to confirm their coding agent and scope. The default project scope requires a writable experiment folder. User scope makes the integration available across the user's projects. No device address is asked for: ThorVision Desktop connects to the device. A check that ThorVision Desktop is reachable (`--check-desktop`) is optional. The recipient signs in through their coding agent.

Preserve unrelated host settings and existing work. Use the installer's conflict handling, versioned prefix, receipts, and backup behavior. Callback preparation, and run, stop, switch and delete confirmed by the user in ThorVision Desktop, remain separate from PC installation.

## Verify and deliver

Verify the generated files with `python scripts/collect_setup.py --verify "HANDOFF_FOLDER"`. Exercise new collector logic with `python -m unittest discover -s scripts -p "test_*.py"`.

For a developer export intended for others, test an isolated local installation of the exact candidate using a fresh runtime prefix, test home, and workspace. Record the actual operating system, architecture, Node version, selected host, archive hash, and command result. Test repeat installation, configuration preservation, MCP handshake, and SDK access. A generated config does not establish that the host discovered the tools. Reaching ThorVision Desktop, camera preview, callback preparation, and activation need their own evidence.

Keep Windows x64, macOS arm64, and macOS x64 results separate. Portable Node code and Windows tests do not qualify macOS. Historical reports remain attached to their original package. If no native Mac result exists, state that Mac installation is intended but unverified and include a Mac qualification procedure.

Return the skill location, handoff archive and checksum, the recipient's short instruction, and any source or platform gaps. Do not upload, publish, push, or change a device merely to prepare the handoff.
