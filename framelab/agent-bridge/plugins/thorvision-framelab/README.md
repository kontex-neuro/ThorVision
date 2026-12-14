# ThorVision FrameLab control mod

**Current state:** the FrameLab MCP now reaches the device only through ThorVision Desktop, and the local control server and web GUI that this mod's camera pane used have been removed. The MCP tools work from Claude Code once ThorVision Desktop is running and connected to the device; the native pane below does not work until it is reworked onto ThorVision Desktop. Use the FrameLab view in ThorVision Desktop for cameras, preview and the confirmation of Run, Stop and Delete. The rest of this file describes the earlier pane.

Use `/framelab` to watch and control cameras inside Claude Code Desktop.

## Start

Requires Node.js 22+, Claude Code **2.1.312+**, this repository's built `agent-bridge` with its SDK snapshot, and ThorVision Desktop running and connected to the device.

For a persistent installation, add `agent-bridge/plugins` as a local marketplace, then install with the runtime and workspace paths. No device address is configured; the device is reached through ThorVision Desktop:

```powershell
claude plugin marketplace add C:\path\to\agent-bridge\plugins
claude plugin install framelab@thorvision-experimental --scope user --config "bridge_dir=C:/path/to/agent-bridge" --config "workspace=C:/Your/AnalyticsProject"
```

Type `/framelab`. That exact command is the only launcher. The complete FrameLab installer supplies a static bare `/framelab` skill template outside this plugin; the mod handles the command natively, so opening never starts a model turn. For a plugin-only installation without that template, the mod registers the bare `framelab` name once at session start, only when the host's command list shows it is absent. The plugin ships no other start, sidebar or close commands. Change saved settings through `/plugin configure framelab@thorvision-experimental`.

In Claude Code Desktop, the **ThorVision FrameLab** pane opens beside chat. Choose up to two cameras, review their formats and select **Focus** for a larger preview. Open **Analysis Profiles** to choose **Camera for this prompt** and prepare a draft. **Use in chat** fills the composer. The same prompt panel is available below **Camera Grid**. Choose a tested profile in a tile and click **Review & run**. Running `/framelab` again focuses the same pane.

**Open camera workspace** opens the existing web GUI through a private link from this session’s `open_control_panel` tool. In Terminal, use that link to see video. If the bridge connection fails, the pane shows its error and **Retry**. Keep the agent session open while using the link. Each viewer owns its previews. Closing the native pane or a browser tab releases that view’s subscriptions. Existing device capture, recording, and analyses continue.

For development with a source plugin, run `npm ci` and `npm run build` in `agent-bridge` if needed. Sign in using Claude Code's normal login flow, then:

```powershell
.\scripts\start-claude-control.ps1 -Workspace C:\Your\AnalyticsProject
```

Use `-ClaudeExecutable C:\path\to\claude.exe` for a separate installation. The launcher checks the version and inherits Claude's configured account and billing method; the mod never stores provider credentials. Existing API-key configuration still means API billing.

## Chat routing

Installation alone does not change ordinary chats. The mod routes each message on its own:

- An explicit FrameLab camera-analysis request, such as "Detect people with YOLO11n and ByteTrack in the camera view. Show IDs, a two-second trail and the visible count.", takes the device authoring lock and adds the workflow guidance. The agent inspects the contract and capabilities and finishes with `prepare_extension`. The lock is released when the turn completes or the session ends. Preparation owns validation, automatic compatible environment reuse, dependency installation through the PC relay and testing of the exact revision. Failed preparation stays failed; it does not loop or silently activate an older candidate.
- A message that is exactly one bundled demo prompt binds that frozen recipe in hidden context. A message containing both demo prompts asks which one is meant.
- An explicit digital-I/O request, such as "Turn on the LED connected to digital OUT2 until I say stop.", first verifies the stored FrameLab connection through the MCP server. It then receives the direct I/O policy and never takes the authoring lock. A bare "Stop" targets only the last explicit output, and only in a chat that has already used digital I/O. Camera-status LED2/GPIO20, unqualified channels and conditional automation are clarified, never actuated. The mod itself never calls the digital-I/O tools.
- Everything else passes through untouched.

The bundled `framelab:authoring-guide` and `framelab:digital-io` skills are agent-only (`user-invocable: false`) and are chosen from the natural-language request.

The operator reviews Run and Stop on each camera tile and deletion in **Analysis Profiles**. A new conversation keeps the existing camera analysis and saved packages.

## Architecture and boundaries

```text
Native Claude conversation           Desktop camera pane     Browser camera workspace
         | MCP stdio                          |                        |
         v                                    v                        v
Shared ThorVision MCP process ----------- local bearer-protected control server
         |                                        |
         +------------ device API -----+
                            |
             package / dependency / test / activation services
                            |
                    isolated Python worker
                            |
          frame-associated results -> processed preview + recorder
```

Claude launches and owns the MCP child process. `open_control_panel` opens its loopback server on a random port; it closes with that MCP session. The URL contains a short-lived session token in its fragment, which the browser removes from the address bar and retains in tab session storage. Do not publish that URL. Local Host/Origin checks reject unrelated web origins.

The ThorVision MCP surface exposes authoring, preparation and status, not activation or cleanup. The launcher limits built-in model tools to Read. User-configured MCP integrations and other plugins retain their native settings. The control token is still available through MCP, so this is a trusted local integration, not cryptographic proof of a human click. Adding unrestricted shell/HTTP tools removes that separation. Device readiness, exact-digest/config checks, revision conflicts and protected cleanup are enforced independently by the device/control APIs.

The current device API is intended for the trusted device LAN. Multi-user deployment needs device authentication and authorization. This mod neither adds device TLS nor exposes a public network service.

## Verification

Run `npm test` in `agent-bridge`, and `claude plugin validate .` and `claude plugin test` in this directory. In the Desktop engine, check that `/framelab` is the only FrameLab entry, the first invocation draws the camera grid, a camera with 95 formats exposes its final format, and closing the pane releases only its previews. Check the separate web GUI and the terminal link. Use live cameras to evaluate capture, reconnects and detection on the intended scene.

This first mod targets Claude Code. Codex and Gemini can use the same MCP server but do not gain Claude's native pane. The existing ThorVision desktop adapters for those providers are unchanged.
