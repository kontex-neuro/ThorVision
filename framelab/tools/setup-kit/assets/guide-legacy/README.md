# Install FrameLab with your coding agent

Extract the complete ZIP and open this folder in Codex or Claude Code. You do
not need the developer setup-kit skill. The included installer sets up FrameLab
Agent @VERSION@, its WebUI, authoring skills and the native Claude sidebar.

Copy this prompt into your agent.

```text
Read README.md and AI-INSTALL.md in this extracted package and install the included FrameLab package for my current user in the agent I am using.

Use the connection bundled with the installer for a new workspace unless I supplied a different device. If I already have a FrameLab workspace, use it and preserve its current device connection. Otherwise, choose an experiment workspace under my home Documents/FrameLab folder.

Use the packaged root installer and verify the manifests and locked dependencies. For Claude Code, use the native mod with --claude-scope user. For Codex, use --codex-scope both. Preserve unrelated settings, provider login and existing experiments; use the managed upgrade and backup behavior for an existing FrameLab installation. Ask only for missing information.

Check local installation and the device API, report actual tool discovery separately, and tell me how to start FrameLab in a fresh session. Do not update the device server, change device time, or start an analysis during installation.
```

Node.js 22+ with npm and the chosen agent are prerequisites. Sign in through
the agent's normal login. Let the agent identify the actual OS and architecture.
The shared package is intended for Windows and macOS; native Mac qualification
remains pending. See `PLATFORMS.md` and `ASSESSMENT.md` for evidence limits.

After installation, start a fresh session. Claude Code uses `/framelab` to open
its sidebar; Codex uses `$thorvision-framelab` and can open the web control panel.
In Terminal, follow the web link for video. In either grid, choose the
**Analysis camera** beside **Examples** before sending your request. Review the
passing test and click **Run on camera** when ready.

The camera-device update is a separate operation. Administrator time setup is
documented in `payload/FrameLab/TIME-SYNC.md`.

The original payload is unchanged under `payload/FrameLab/`. Its runtime archive
SHA-256 is `@RUNTIME_SHA@`. Compare the handoff ZIP with the separately supplied
trusted checksum before executing it. The handoff manifest checks file integrity.
