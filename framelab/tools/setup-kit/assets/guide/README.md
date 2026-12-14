# Install FrameLab @VERSION@

You need Node.js 22 or newer with npm and either Codex or Claude Code installed and signed in.

1. Extract the complete ZIP. In the extracted folder, open **FrameLab Setup.cmd** on Windows or **FrameLab Setup.command** on macOS. If macOS won't open it because Apple can't verify it, open **System Settings → Privacy & Security**, click **Open Anyway** next to FrameLab Setup.command, and confirm.
2. Choose your coding agent. Choose **This project** (default) for one experiment and select a writable experiment folder. Choose **My user account** to use FrameLab across projects.
3. Confirm the **agent**, **scope**, and, for **This project**, the **experiment folder**. Select **Install**.
4. Start ThorVision Desktop and connect the device there. Start a fresh session in your coding agent and ask, “Open FrameLab.” For **My user account**, open or choose the experiment project when you start FrameLab.

No device address is needed: ThorVision Desktop connects to the device, and the FrameLab panel is in ThorVision Desktop. New Claude Code installations use the standalone FrameLab MCP server and portable skills.

For terminal installation, upgrades, or an existing Claude mod, see [AI-INSTALL.md](AI-INSTALL.md). For the FrameLab panel and analysis controls, see [Using FrameLab](payload/FrameLab/USE-FRAMELAB.md).

To verify the download, compare the complete ZIP with the separately supplied SHA-256. The runtime archive inside this kit has SHA-256 `@RUNTIME_SHA@`. [Platform evidence](PLATFORMS.md) · [Package assessment](ASSESSMENT.md)
