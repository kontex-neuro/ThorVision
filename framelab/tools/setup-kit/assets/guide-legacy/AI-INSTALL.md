# Install this FrameLab package

Complete the requested local PC installation using this package's root installer. Preserve unrelated agent settings. This package connects to an already configured camera device; do not request device SSH access or deploy device services.

## Collect the inputs

Identify the current host as `codex`, `claude`, `opencode`, or `gemini` and use an absolute, writable project folder. For a new workspace, use the bundled connection by omitting `--device-url`. Use that flag if the user supplies a different device. For an existing workspace with a custom connection, preserve the device URL recorded in `.thorvision/framelab-distribution.json`.

Check `node --version`, `npm --version`, and the selected agent's version. The packaged installer requires Node.js 22 or newer. Its Claude mod requires Claude Code 2.1.312 or newer. Check `PLATFORMS.md` before claiming support for the current operating system and architecture. If prerequisites are missing, install them through their official supported method within the user's authorization, or name the remaining user action. Provider credentials stay in the native agent's login flow.

Use the supplied `handoff-manifest.json` to identify the exact payload. A matching checksum establishes consistency; use the trusted delivery source or separately supplied checksum to establish provenance. Review `ASSESSMENT.md` and any developer-build compatibility notes before describing the package as current source or compatible with the camera device. A PC installer does not update the camera-device server.

## Run the packaged installer

Run from the extracted handoff root. Replace `AGENT` and `ABSOLUTE_PROJECT_PATH` with real inputs first. This command form works in PowerShell and macOS Terminal:

```text
node "payload/FrameLab/install-framelab.mjs" --agent AGENT --workspace "ABSOLUTE_PROJECT_PATH" --check-device
```

Use exactly one of `codex`, `claude`, `opencode`, or `gemini` for `AGENT`. Windows paths can use `C:/Users/you/Documents/FrameLab/experiment`. Mac paths can use `/Users/you/Documents/FrameLab/experiment`.

Claude defaults to the native mod. Add `--claude-mode skill` only when the user chooses the skill-only route. Keep one FrameLab MCP registration per project. Do not install both Claude routes.

The wrapper verifies the original distribution and runtime, installs locked dependencies from the included offline npm cache, configures the chosen host, and checks MCP, SDK, and WebUI access. `--check-device` adds read-only compatibility checks. Omit that flag for an explicitly local-only installation and report device connectivity as unchecked.

Newer device packages also report analysis capacity and native time synchronization. A time warning does not prevent local installation. Read `payload/FrameLab/TIME-SYNC.md` for administrator provisioning if dependency downloads fail because the device clock is wrong. Preserve TLS certificate verification.

If a setting or skill conflicts, preserve it and inspect the installer's specific error. Use its existing managed-upgrade and backup behavior. Do not bypass checksum failures, rewrite unrelated configuration, improvise a public npm package, or silently enable a second FrameLab server.

## Verify discovery and hand back control

Require a successful installer result. Record operating system, process architecture, Node version, selected host, runtime archive hash, and workspace in a local installation result. Keep private addresses and machine paths out of a distributable publisher bundle.

Restart the selected agent in the configured workspace if needed, then complete its normal trust or tool approval steps. Confirm the host actually exposes FrameLab tools. Distinguish local installation, host discovery, and device compatibility results. Neither a configuration file nor a device compatibility response proves advancing camera video.

Read `payload/FrameLab/USE-FRAMELAB.md` for the commands supported by the installed package and host. Give the user the matching startup command and preview controls. Keep the owning agent session open while its panel is in use.

Installation does not prepare or activate an analysis. When the user requests processing, use the advertised SDK and `prepare_extension`, then leave Run, Stop, Restore, and cleanup to the reviewed human controls.

Report actual results, the next invocation, and any unresolved platform or connectivity gap.

@SOURCE_NOTICE@
