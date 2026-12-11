# Historical: FrameLab Agent 0.1.0 candidate 10 setup notes

> Archived from `docs/SETUP.md` on 2026-12-07.
> It applies only to the candidate 10 archive and the AIO 0.1.12 device
> release. For the current build, read [../SETUP.md](../SETUP.md).

This guide describes the shared installation resources and platform checks for
FrameLab Agent 0.1.0 candidate 10. In Claude Code Desktop, the sidebar and web
GUI can both show live cameras. Candidate 10 platform evidence is listed under
[Qualification status](#qualification-status).

## Quick start for candidate 10

The same candidate 10 ZIP supplies Windows and macOS installation resources.
Windows x64 has been tested; native macOS acceptance is pending. On Apple
silicon, use arm64 Node.js; on Intel Macs, use x64 Node.js.

1. Install Node.js 22+ and Claude Code or Codex, and sign in to the chosen agent.
2. Extract the complete candidate 10 ZIP. Open PowerShell or Terminal in its
   top-level folder, where `payload/` is visible. Replace `DEVICE_IP` below
   with the AIO's current address.
3. Run the command for your agent. `$HOME` works in PowerShell and macOS shells.

Claude Code, with its native sidebar installed for the current user:

```sh
node "payload/FrameLab/install-framelab.mjs" --agent claude --claude-scope user --workspace "$HOME/Documents/FrameLab/Claude" --device-url "http://DEVICE_IP:8000/framelab" --check-device
```

Codex, with user and configured-workspace registration:

```sh
node "payload/FrameLab/install-framelab.mjs" --agent codex --codex-scope both --workspace "$HOME/Documents/FrameLab/Codex" --device-url "http://DEVICE_IP:8000/framelab" --check-device
```

Start a fresh agent session after installation. In Claude, type `/framelab`.
In Codex, invoke `$thorvision-framelab` and ask it to open the control panel.
Terminal users follow the web link for video. In the native sidebar, choose
a camera under **Analysis camera** beside **Examples**, then describe the
analysis in chat. **Analyse this camera** on a native tile opens its controls.
After preparation and testing pass, review the camera and click **Run on camera**.
Close the pane or tab to release that view's previews; use **Stop** in the
analysis controls to stop the analysis itself.

## Device updates for AIO 0.1.12 (device provisioning)

Device updates are separate from agent installation. With the Windows AIO
version updater, keep its extracted folder together, open
`bin/ThorVisionDevUpdater.exe`, enter the AIO address, select **DEV**, and
refresh the version list. Select **0.1.12**, review the package, and click
**Install now** when that version is published and listed. This updater
executable is a Windows build; it is not a macOS application.

AIO 0.1.12 requires the device's inner updater **1.2.2**. A device already on
updater 1.2.1 needs the approved one-time SSH recovery before this application
update; future compatible updater upgrades use the normal client. Password
authentication is supported. See the
[AIO recovery and DEV test guide](https://github.com/kontex-neuro/videoserver/blob/53462324f8a06d52857cec33107aed794a8d15c6/docs/aio-updater-recovery.md).
The agent installer does not perform device maintenance or activate analyses.

For administrator time provisioning, read
[Time synchronization](../../tools/setup-kit/assets/distribution/TIME-SYNC.md).

## Qualification status

| Target | Candidate 10 status |
| --- | --- |
| Windows x64 | Candidate 10 passed clean installations and upgrades for both agents. The Claude Desktop engine found `/framelab` and connected to MCP. Chromium checks used two simulated cameras. Native Windows NTP provisioning, live camera and physical boot/reconnection checks remain pending. |
| macOS Apple silicon | Native installation and host qualification pending |
| macOS Intel | Native installation and host qualification pending |

The candidate 10 runtime archive has SHA-256
`43620676f0bf67d2517e1a14484331232c0498f27af1e06cb0b961cf8d7176b8`.
See the [candidate 10 qualification record](../../provenance/framelab-0.1.0-candidate10-qualification.json).

Candidate 10 was installed for the local user in Claude Code and Codex at the
time of that record.
