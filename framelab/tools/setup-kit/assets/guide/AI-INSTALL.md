# Install FrameLab from the terminal

For the setup window, open **FrameLab Setup.cmd** on Windows or **FrameLab Setup.command** on macOS. The macOS launcher isn't signed: if macOS won't open a downloaded copy, the operator allows it in **System Settings → Privacy & Security → Open Anyway**. Don't remove the download quarantine for them. Use this page when the operator chooses a terminal install.

## Confirm the installation target

- **Agent** — Codex or Claude Code, installed and signed in.
- **Scope** — **This project** (default) or **My user account**.
- **Experiment folder** — For **This project**, confirm the absolute path to the writable experiment folder. For **My user account**, the user opens or chooses the experiment project when starting FrameLab.

Check that Node.js 22 or newer and npm are available. Compare the ZIP with the separately supplied checksum. The package contains the locked runtime dependencies. No device address is needed: ThorVision Desktop connects to the device.

## Install

Run one command from the extracted folder containing `payload/`. Replace `codex` with `claude` for Claude Code.

**This project.** Replace `ABSOLUTE_PROJECT_PATH` with the folder the operator confirmed.

```text
node "payload/FrameLab/install-framelab.mjs" --agent codex --scope project --workspace "ABSOLUTE_PROJECT_PATH"
```

**My user account**

```text
node "payload/FrameLab/install-framelab.mjs" --agent codex --scope user
```

For an upgrade, use the existing agent and scope. If the older setup installed Codex in both scopes, choose **My user account** to upgrade its recorded user registration. For a project install, choose the existing experiment folder. Claude Code uses the standalone FrameLab MCP server and portable skills. If the older FrameLab plugin is still enabled, FrameLab Setup lists "Disable old FrameLab plugin" for approval; select it and install. Setup backs up each settings file and disables the plugin in its original scope. If the old mod's `/framelab` command (or `/close-framelab`, `/start-framelab`) is still installed, setup lists "Remove old /framelab command" as a separate item, even when the plugin is already off. Select it to remove the unedited copy after a backup; edited copies stay and are listed under "Left in place".

## Open FrameLab

After local setup succeeds, start ThorVision Desktop and connect the device there. Then open a fresh agent session in the experiment project and ask, “Open FrameLab.” Complete any normal tool approval in the host. The FrameLab panel opens in ThorVision Desktop, beside the camera settings. To check that ThorVision Desktop is reachable, add `--check-desktop` to the install command, or run `payload/FrameLab/check-install.mjs` with the same scope options and `--check-desktop`.

If setup fails, report the failing step and its error. [Installation checks by platform](PLATFORMS.md) · [Using FrameLab](payload/FrameLab/USE-FRAMELAB.md)

@SOURCE_NOTICE@
