# Set up FrameLab

Use the complete `FrameLab-Agent-0.1.0-easy-setup-r2.zip` on your Windows PC or Mac. Before you begin, install Node.js 22 or newer with npm, and make sure you can start and sign in to Codex or Claude Code.

## Install on your computer

1. Extract the entire ZIP. In the extracted folder, open **FrameLab Setup.cmd** on Windows or **FrameLab Setup.command** on macOS.

   FrameLab Setup isn't signed by Apple, so macOS may refuse to open a downloaded copy because it can't verify it. Open **System Settings → Privacy & Security**, scroll to **Security**, click **Open Anyway** next to FrameLab Setup.command, and confirm. You need to do this once for each downloaded ZIP. If your Mac doesn't offer **Open Anyway**, open Terminal, type `sh ` followed by a space, drag FrameLab Setup.command into the window, and press Return.
2. Choose your installed coding agent, **Codex** or **Claude Code**.
3. Choose where to install FrameLab.

   | Scope | When to choose it | Folder needed |
   | --- | --- | --- |
   | **This project** (default) | Use FrameLab in one experiment. | Select the experiment's writable project folder. Keep the extracted installer in a separate folder. |
   | **My user account** | Use FrameLab across your projects on this computer. | Open or choose the experiment project when you start FrameLab. |

4. On the review screen, confirm the **agent**, the **scope**, and, for **This project**, the **experiment folder**. Select **Install**.
5. After local setup succeeds, start a fresh session in your coding agent and ask, “Use FrameLab to open the camera workspace.” Follow the link it gives you. Keep that chat open while using the camera workspace.

The ZIP includes the runtime dependencies and the device connection. You can install while the camera device is disconnected. When it is connected, ask FrameLab to check the device or open a live preview. [Camera controls](USING.md) · [Setup verification](../provenance/framelab-0.1.0-easy-setup-r2-qualification.json)

## Upgrade an existing installation

Extract the new ZIP into a fresh folder. Open the launcher, select the same agent and scope, and select the same experiment folder for a project install. Review the selection before installing.

If the older setup installed Codex in both scopes, choose **My user account** to upgrade the user registration. Setup can update the registration recorded by the earlier installer and keeps a backup of the changed configuration.

New Claude Code installs use the standalone FrameLab MCP server and portable skills. If setup finds the old FrameLab plugin enabled, the setup window lists "Disable old FrameLab plugin" with its scope. Select it and click Install: setup backs up each Claude settings file, turns the plugin off in its original scope (through `claude plugin disable` when available) and then installs the standalone MCP. If you leave it unselected, setup stops without changing anything.

The old mod also left bare commands: `/framelab` (it opened the retired sidebar), `/close-framelab` and a project's `/start-framelab`. When setup finds an unedited copy recorded by the old mod, in your user account or in the chosen project, it lists "Remove old /framelab command" with its scope, even if the plugin is already disabled. Select it to remove the copy. Setup first saves it under `skill-backups` in the same Claude folder (`~/.claude/skill-backups` or the project's `.claude/skill-backups`). An edited copy, or one the old plugin still uses in another project, is left in place and listed under "Left in place". If you leave the item unselected, the command stays and FrameLab still installs. Running setup again after the migration changes nothing.

## Verify a download

Compare the ZIP's SHA-256 with the checksum supplied by the maintainer. Replace `PATH_TO_SETUP_ZIP` with the downloaded file.

**PowerShell**

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath "PATH_TO_SETUP_ZIP").Hash
```

**macOS Terminal**

```sh
shasum -a 256 "PATH_TO_SETUP_ZIP"
```

For terminal installation, see `AI-INSTALL.md` in the extracted ZIP. For device software, use the ThorVision updater. Device clock setup is handled separately by the site administrator. [Time synchronization](../tools/setup-kit/assets/distribution/TIME-SYNC.md) · [Build a setup ZIP](../README.md#build-a-setup-zip)
