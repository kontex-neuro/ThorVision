# Install FrameLab from this folder

For the setup window, open **FrameLab Setup.cmd** on Windows or **FrameLab Setup.command** on macOS in the outer folder of the extracted ZIP. The macOS launcher isn't signed: if macOS won't open a downloaded copy, the operator allows it in **System Settings → Privacy & Security → Open Anyway**. Don't remove the download quarantine for them. For a terminal install, use the commands below from the folder containing `install-framelab.mjs`.

Install Node.js 22 or newer with npm and sign in to the coding agent you will use. Confirm the **agent** (Codex or Claude Code) and **scope**. For **This project** (default), also confirm the absolute path of the writable experiment folder. For **My user account**, choose an experiment project when starting FrameLab.

## This project

Replace `ABSOLUTE_PROJECT_PATH` with the experiment folder. Replace `codex` with `claude` for Claude Code.

```text
node "install-framelab.mjs" --agent codex --scope project --workspace "ABSOLUTE_PROJECT_PATH"
```

## My user account

```text
node "install-framelab.mjs" --agent codex --scope user
```

Use `--agent claude` for a Claude Code user-account install. New Claude Code installs use the standalone MCP server and portable skills. If the older FrameLab plugin is still enabled, the installer stops without changes; after the user approves disabling it, rerun with `--disable-legacy-plugins`. The installer backs up each Claude settings file and disables the plugin in its original scope. The old mod's bare commands (`/framelab`, `/close-framelab`, project `/start-framelab`) are removed only with `--remove-legacy-skills` followed by the approved ids from `--preflight` (comma-separated) or `all`. Each copy is backed up under `skill-backups` first. Edited copies are kept. `--preflight` lists what needs approval (`legacyPlugins`, `legacySkills`) and what stays (`keptSkills`) without changing anything.

No device address is needed: ThorVision Desktop connects to the device. After local setup succeeds, start ThorVision Desktop and connect the device there, then start a fresh agent session in your experiment project and ask, “Open FrameLab.” The FrameLab panel opens in ThorVision Desktop. To check that ThorVision Desktop is reachable, add `--check-desktop` to the install command or run `check-install.mjs` with the same scope options and `--check-desktop`. [Using FrameLab](USE-FRAMELAB.md)
