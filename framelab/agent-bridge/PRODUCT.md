# Product

<!-- impeccable:product-schema 1 -->

## Platform

ThorVision Desktop (human controls) and the user's coding agent (MCP tools)

## Users

Scientists running animal experiments, for example recording a mouse, who need computer-vision analysis such as object tracking or behaviour recognition. They are experts in their research, not in software or computer vision. They work with any supported coding agent (Codex, Claude or Gemini, through the ThorVision desktop app, an IDE or Claude Code) beside a ThorVision camera.

## Product Purpose

The user describes an analysis task in plain language to their agent. The agent builds it as a camera extension through the ThorVision MCP tools, and the bridge tests it on the device. The user then runs it on a real camera from the human controls. Success: at any moment the user knows what to do next and how to ask for it, sees the live processed video, and can get the data out.

## Positioning

The analysis is written by the user's own agent from the scientist's words and runs on the camera device itself, on the live stream, beside recording. No CV programming, SSH or model training workflow is required of the user, and no particular agent is required.

## Operating Context

- Requests are made in the agent's own chat, or under "describe your task" in ThorVision Desktop's **FrameLab tools** dialog.
- ThorVision Desktop is the agent-neutral human surface and the only route to the device; the bridge reaches it through the Desktop gateway and serves no panel of its own. `open_control_panel` brings the FrameLab panel to the front.
- The **FrameLab panel** sits beside the camera settings: run, stop, switch, the readings and the analysis area. The **FrameLab tools** dialog holds "describe your task", saved analyses and agent activity.
- The ThorVision FrameLab mod (`plugins/thorvision-framelab`) registers the MCP server for Claude Code and adds turn guidance; `/framelab` brings the FrameLab panel forward in ThorVision Desktop.
- The device keeps the active and previous extension per camera. Changes are bound to exact revisions. Run, stop, switch or delete requested by an agent appear in ThorVision Desktop as a request the user confirms there.

## Capabilities and Constraints

- A failed test, an analysis fault, a failed action and ThorVision Desktop not running reach the agent as the device's or Desktop's own message.
- Device tests use fixture frames; they prove the extension runs, not that detection is accurate.
- Open: the analytics API exposes no recording status and no data export. A warning before a mid-recording switch and a "Get data" action need a device or recorder API that does not exist in this bridge yet.

## Evidence on Hand

- Real camera: KonteX-XC-U3, connected through ThorVision Desktop.
- Real extensions: `yolo11n-bytetrack-person`, `thorvision-mod-smoke` and an agent-built `arena-mouse-tracker`. Do not show invented examples as results.

## Product Principles

1. Guide the next step. Every state tells the user what to do next and how to ask their agent for it.
2. Show the result, not the machinery. The live video and plain-language status come first; revisions, hashes and paths are not shown. Error text from the device is the exception: it is always shown in full.
3. Nothing changes silently. Stopped or degraded processing, stale video and failed tests are detected and stated.
4. The scientist's language. Tasks, animals, behaviours and data, not packages, digests or candidates.
5. Agent-neutral, reviewed changes only. Any agent can drive the work; the camera changes only after the user confirms the exact change.
