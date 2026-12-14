# Build and export a FrameLab PC setup kit

## Export a developer revision

Use `scripts/build_setup.py` after changing the MCP, authoring skills, or installer. Supply current source and a verified complete distribution folder, or a ZIP containing only that distribution. For a previous outer handoff, extract it and select `payload/FrameLab`; the outer guides are not distribution members. The reference supplies the verified dependency cache; the new runtime comes from the selected checkout.

The script calls the standalone builder with the selected skill directory. It assembles the runtime archive, current installer adapters, authoring skills, and locked source snapshot. It verifies the cache against the runtime lock before reuse. The new distribution uses standalone MCP and skills for Claude Code. Collection of archived native mod packages preserves their original payload.

The exporter records a `developerBuild` provenance object and new file hashes. Historical reports do not qualify the new candidate. Fresh installation and platform checks begin as pending, then receive actual results for the exact archive. The outer collector generates the user-facing guides and final ZIP.

In the demo edition, user requests describe only the desired detection, overlays, zones and counts. The exporter refreshes `DEMO-PROMPTS.md` so an older reference kit cannot carry technical restore instructions into the new user guide. The collector generates the same plain requests under `prompts/` and keeps exact recipe restoration, tool names and identity checks in `AI-INSTALL.md` and the agent instructions. Recipe payloads and their manifests remain unchanged; the chosen demo still restores frozen bytes in the background.

After a fresh installation test, write a distributable result under `verification/` in the adjacent `HANDOFF-distribution` folder. Bind it to the runtime archive SHA-256. Record the actual operating system, architecture, tools, checks, and limits. Keep private test-machine paths, tokens, and raw personal configuration out of that report. Update only the qualification fields supported by those checks. Recompute the distribution manifest for this intentionally added evidence, verify it again, then collect it into a new handoff output. Preserve the previous candidate and historical reports. An offline MCP doctor does not establish live host conversation, a reachable ThorVision Desktop, or camera operation.

`--runtime-kit` selects a prebuilt deploy-kit instead of running the builder. Use it only when its source and asset identities match the selected checkout. This option is also useful for isolated exporter tests.

## Use an assembled kit

The collector accepts the `thorvision.framelab-distribution/1` layout used by the supplied FrameLab setup ZIP. It requires these installation components:

- `install-framelab.mjs`, `verify-bundle.mjs`, and `check-install.mjs`.
- `distribution-manifest.json` with hashes of all other payload files.
- `runtime-kit/release-manifest.json`, its named runtime archive, and installation helpers.
- `dependencies/manifest.json` and the package's minimal offline npm cache.
- `skills/thorvision-framelab/SKILL.md` and the compatibility skill.
- `standalone-scope.mjs` and `codex/codex-config.mjs` for standalone distributions. Archived native-mod distributions retain their original marketplace requirements.
- The package's original usage guides, licenses, and verification records.

Only the supported top-level files and component directories are collected. The collector rejects unlisted files, links, unsafe archive paths, duplicate names, missing components, and changed hashes. This verifies content consistency. Authenticate the publisher or compare a separately supplied trusted checksum before executing an installer.

The platform launchers and manual setup both use the root `install-framelab.mjs` wrapper. It owns offline dependencies, scoped host registration, conflict checks, and receipts.

## Refresh from maintained sources

Resolve actual checkouts rather than copying paths from another workstation. The ThorVision repository owns `agent-bridge`; the ai-skills repository owns the portable authoring skill.

1. Record the intended revisions, dirty state, and exact input hashes. Preserve existing working-tree changes.
2. Inspect `agent-bridge/deployment/README.md`, `build.mjs`, `runtime/package.json`, and the dependency lock.
3. Build the generic runtime with the repository's locked development dependencies:

   ```text
   npm ci
   npm run pack:standalone -- --skill-dir "ABSOLUTE_PATH_TO_THORVISION_FRAMELAB_SKILL"
   ```

4. Inspect the generated `release-artifacts/deploy-kit-*` manifest and archive. The builder includes compiled MCP modules, SDK reference, CLI, authoring skills, and the production lock. It contains no web panel: the FrameLab panel is in ThorVision Desktop.
5. Assemble the remaining distribution layers deliberately. The generic builder does not itself create the complete root installer or portable npm cache.
6. Use the maintained installer adapters and the selected reference distribution's verified dependency cache.
7. Export only locked dependency tarballs and the minimal verified registry metadata needed by offline npm. Do not copy a personal npm cache or install-time login data. If the lock changes, regenerate and verify the cache for that lock.
8. Recompute a new release manifest for the intentionally assembled files. Re-run installer and host discovery checks against that exact candidate. Old verification reports are historical evidence, not passing checks for the new hashes.
9. Run the collector on the new distribution to generate the recipient handoff.

The developer exporter assembles these layers using the selected reference kit. If installer contracts or production dependencies change beyond that reference, refresh and verify those layers deliberately. A prose guide cannot make an old runtime contain newer code. The collector's optional source comparison remains diagnostic and never overlays source files onto a sealed runtime.

## Changes to the camera-device server

Keep PC export and camera-device deployment separate. The PC kit contains the MCP server, which reaches the device only through ThorVision Desktop. A modified device backend or callback runtime needs its own source revision, build artifact, deployment process, and compatibility check.

Before sharing a release with such changes, document the required endpoint, SDK and protocol identities, new capabilities, minimum compatible device revision, migration behavior, and preview expectations. Ship a reviewed compatibility note with the developer release evidence. When no device release or check exists, record that gap. Do not distribute a device address, SSH credential, active callback state, or prepared environment as an installation prerequisite.

## Qualify a Mac installation

Use an actual Mac, separately for Apple silicon and Intel when both are claimed. Record `sw_vers`, `uname -m`, Node's platform and architecture, npm, and the selected host version. A translated x64 process on Apple silicon does not qualify a native arm64 installation.

Use a fresh test home, runtime prefix, and workspace through the installer's existing flags. Run local installation without `--check-desktop` first. Check offline dependency installation, repeat installation, receipts, MCP handshake, and SDK access. Check the chosen host's normal workspace trust and actual tool discovery separately.

Start ThorVision Desktop, connect the device there, and run the installer or `check-install.mjs` with `--check-desktop`. Observe advancing preview frames in ThorVision Desktop when preview verification is in scope. Installation does not prepare or activate an analysis.

For Claude Code, verify that its MCP connection starts and the portable skill brings the FrameLab panel forward in ThorVision Desktop. Complete provider login through Claude Code.

## Reference-package observation

The user-supplied `ThorVision-FrameLab-0.2.0-Setup.zip` was inspected on 2026-11-10. It contains a complete installer and historical Windows evidence. Its native macOS evidence is pending. Its runtime and Claude hook predate the camera filtering, raw-preview display, and earlier-analysis chooser observed in the development checkout on that date. Reinspect actual inputs on every collection; this paragraph does not identify a future release.
