# ThorVision FrameLab Agent

FrameLab lets you prepare an analysis for a ThorVision camera with your coding agent and review the result before running it on the camera. Its controls are in ThorVision Desktop, which also connects to the device.

## Install FrameLab

You need Node.js 22 or newer with npm and a working installation of Codex or Claude Code.

1. Extract the complete `FrameLab-Agent-0.1.0-easy-setup.zip`. Open **FrameLab Setup.cmd** on Windows or **FrameLab Setup.command** on macOS. If macOS won't open it because Apple can't verify it, open **System Settings → Privacy & Security**, click **Open Anyway** next to FrameLab Setup.command, and confirm.
2. Choose the coding agent you use. Choose **This project** (default) for one experiment and select its writable folder, or **My user account** to use FrameLab across projects.
3. Review the agent and scope. For **This project**, also confirm the experiment folder. Select **Install**.
4. Start ThorVision Desktop and connect the device there. Start a fresh session in your coding agent and ask, “Open FrameLab.” For a user-account install, open or choose an experiment project when you start FrameLab.

No device address is needed: ThorVision Desktop connects to the device, and the FrameLab panel is in ThorVision Desktop. [Setup and upgrades](docs/SETUP.md) · [Using FrameLab](docs/USING.md)

## Build a setup ZIP

You need Node.js 22 or newer with npm, Python 3.9 or newer, and the [verified reference ZIP](#get-the-reference-package). Build from the project root.

```text
npm ci --prefix agent-bridge
python build-package.py
```

In Windows PowerShell, use `npm.cmd` if PowerShell blocks `npm.ps1`. The builder verifies the reference, compiles the current source, and creates a new setup ZIP and SHA-256 file in `dist/`. It also writes the extracted handoff and a build record there. The [exporter guide](tools/setup-kit/SKILL.md) covers custom names, offline dependency updates, and the lower-level build commands.

### Get the reference package

The default reference ZIP is recorded in [release-plan.json](release-plan.json). Copy that ZIP from the maintainer or a reviewed release asset to `agent-bridge/release-artifacts/`. To use a copy stored elsewhere, run `python build-package.py --reference "PATH_TO_ZIP"`.

The reference supplies the offline dependency cache. The build record identifies the source and runtime used for the new package. Platform checks apply to the artifact named in each qualification report. [Area-zoom qualification report](provenance/framelab-0.1.0-area-zoom-visibility-qualification.json)

## Build the installers

The Windows installer and the macOS disk image wrap a setup kit together with a Node.js runtime, so users need no Node.js of their own. [node-runtime.json](packaging/installers/node-runtime.json) pins the Node.js release. Download its archive for your platform from the address in that file; the build checks the SHA-256.

On Windows you need [Inno Setup 6](https://jrsoftware.org/isinfo.php). Keep the output folder path short: the build stops when the staged paths would pass the Windows limit of 259 characters.

```text
python build-package.py --name FrameLab-Agent-0.1.1-setup-kit --output-dir work\kit
packaging\installers\windows\build.ps1 -Handoff work\kit\FrameLab-Agent-0.1.1-setup-kit -NodeArchive node-v24.19.0-win-x64.zip -OutputDir work\win
```

On a Mac with Apple silicon you need the Xcode command line tools.

```text
python3 build-package.py --name FrameLab-Agent-0.1.1-setup-kit --output-dir work/kit
packaging/installers/macos/build.sh --handoff work/kit/FrameLab-Agent-0.1.1-setup-kit --node-archive node-v24.19.0-darwin-arm64.tar.gz --output-dir work/mac
```

Each command prints the path of the installer it built. These local builds are unsigned. To check an installed copy, run [smoke-test.mjs](packaging/installers/smoke-test.mjs) with the Node.js runtime that the installer installed. It sets up Codex and Claude Code in a temporary home folder and starts the registered MCP server.

### Publish the installers

Pushing a tag runs the [publish workflow](.github/workflows/publish.yml). It builds the kit, signs and tests both installers, and uploads them with a `manifest.json` to the release bucket. The tag's version must match [release-plan.json](release-plan.json).

| Tag | Result |
| --- | --- |
| `dev-vX.Y.Z` | Development build in `dev/vX.Y.Z/<platform>/`. A later build of the same version replaces it. |
| `vX.Y.Z` | Release in `dist/vX.Y.Z/<platform>/` and a GitHub Release. Needs a `## [vX.Y.Z]` section in [docs/CHANGELOG.md](docs/CHANGELOG.md). A published release cannot be replaced. |

A second workflow then rebuilds `versions.json`, the list of published builds at the bucket root. Pull requests run the tests and build the kit. Add the `build-installers` label to a pull request to build and test unsigned installers too.

The workflow downloads the reference ZIP from the GitHub Release tagged `reference-<name>`, where `<name>` is `currentPcDevelopmentBuild.name` in release-plan.json. When release-plan.json names a new reference build, upload its ZIP to a release with the matching tag.

## Project layout

| Path | Contents |
| --- | --- |
| `agent-bridge/` | MCP server, Claude Code mod, SDK snapshot and runtime build |
| `skills/` | Portable authoring skills |
| `packaging/reference-installer/` | Installer source and tests |
| `packaging/installers/` | Windows installer and macOS disk image builders, pinned Node.js runtime and install check |
| `tools/setup-kit/` | Package builder, verifier and guide templates |
| `.github/workflows/` | Installer publishing and the published-builds list |
| `docs/` | Setup and operator guides and the changelog, with older instructions under `docs/history/` |
| `provenance/` | Release and qualification records |
| `dist/` | Generated installable ZIPs and checksums |
| `agent-bridge/release-artifacts/` | Local reference ZIP and standalone runtime builds |
