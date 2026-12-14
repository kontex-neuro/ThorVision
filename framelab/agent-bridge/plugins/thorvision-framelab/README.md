# ThorVision FrameLab mod for Claude Code

This mod registers the FrameLab MCP server for Claude Code and adds turn guidance for FrameLab
work. It has no pane of its own: the FrameLab panel and every human control are in ThorVision
Desktop, which also connects to the device. The FrameLab tools reach the device only through
ThorVision Desktop.

## Start

Requires Node.js 22+, Claude Code **2.1.312+**, this repository's built `agent-bridge` with its SDK snapshot, and ThorVision Desktop running and connected to the device.

For a persistent installation, add `agent-bridge/plugins` as a local marketplace, then install with the runtime and workspace paths. No device address is configured; the device is reached through ThorVision Desktop:

```powershell
claude plugin marketplace add C:\path\to\agent-bridge\plugins
claude plugin install framelab@thorvision-experimental --scope user --config "bridge_dir=C:/path/to/agent-bridge" --config "workspace=C:/Your/AnalyticsProject"
```

Type `/framelab`. The mod calls the session's `open_control_panel` tool, which brings the FrameLab panel forward in ThorVision Desktop, and answers in chat; it does not start a model turn. If ThorVision Desktop is not running, the answer says so. The complete FrameLab installer supplies a static bare `/framelab` skill template outside this plugin. For a plugin-only installation without that template, the mod registers the bare `framelab` name once at session start, only when the host's command list shows it is absent. Change saved settings through `/plugin configure framelab@thorvision-experimental`.

Where things are in ThorVision Desktop:

- The **FrameLab panel** beside the camera settings: run, stop and switch an analysis, its readings, and the analysis area.
- The **FrameLab tools** dialog: describe your task, saved analyses and agent activity.
- Run, stop, switch or delete requested by an agent appear in ThorVision Desktop as a request the user confirms there.

For development with a source plugin, run `npm ci` and `npm run build` in `agent-bridge` if needed. Sign in using Claude Code's normal login flow, then:

```powershell
.\scripts\start-claude-control.ps1 -Workspace C:\Your\AnalyticsProject
```

Use `-ClaudeExecutable C:\path\to\claude.exe` for a separate installation. The launcher checks the version and inherits Claude's configured account and billing method; the mod never stores provider credentials. Existing API-key configuration still means API billing.

## Chat routing

Installation alone does not change ordinary chats. The mod routes each message on its own:

- An explicit FrameLab camera-analysis request, such as "Detect people with YOLO11n and ByteTrack in the camera view. Show IDs, a two-second trail and the visible count.", receives the workflow guidance. The agent inspects the contract and capabilities and finishes with `prepare_extension`, which owns validation, automatic compatible environment reuse, dependency installation and testing of the exact revision. Failed preparation stays failed; it does not loop or silently activate an older candidate.
- A message that is exactly one bundled demo prompt binds that frozen recipe in hidden context. A message containing both demo prompts asks which one is meant.
- An explicit digital-I/O request, such as "Turn on the LED connected to digital OUT2 until I say stop.", receives the direct I/O policy. A bare "Stop" targets only the last explicit output, and only in a chat that has already used digital I/O. Camera-status LED2/GPIO20, unqualified channels and conditional automation are clarified, never actuated. The mod itself never calls the digital-I/O tools.
- Everything else passes through untouched.

The bundled `framelab:authoring-guide` and `framelab:digital-io` skills are agent-only (`user-invocable: false`) and are chosen from the natural-language request.

## Architecture and boundaries

```text
Native Claude conversation
         | MCP stdio
         v
ThorVision MCP process --- local gateway --- ThorVision Desktop --- device
                                              (FrameLab panel, confirmations)
```

Claude launches and owns the MCP child process (`hooks/start-mcp.mjs`). The MCP surface exposes authoring, preparation and status, not activation or cleanup: run, stop, switch and delete are confirmed by the user in ThorVision Desktop. The launcher limits built-in model tools to Read. User-configured MCP integrations and other plugins retain their native settings.

## Verification

Run `npm test` in `agent-bridge`, and `claude plugin validate .` and `claude plugin test` in this directory. Check that `/framelab` is the only FrameLab entry and that it brings the FrameLab panel forward in ThorVision Desktop.

This mod targets Claude Code. Codex and Gemini use the same MCP server.
