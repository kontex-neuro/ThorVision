---
name: framelab
description: Bring the FrameLab panel forward in ThorVision Desktop.
disable-model-invocation: true
---

`/framelab` brings the FrameLab panel forward in ThorVision Desktop, which
holds every FrameLab control and connects to the device. The FrameLab mod
normally answers this command itself. If you are reading this text, it did not
run in this conversation.

Call `open_control_panel` on the `framelab` MCP server
(`plugin:framelab:framelab`) once, with no arguments. Then tell the user,
briefly:

- The FrameLab panel is in ThorVision Desktop, beside the camera settings: run,
  stop, switch, readings and the analysis area. Describe your task, saved
  analyses and agent activity are in its "FrameLab tools" dialog.
- If the tool answered that ThorVision Desktop is not running, ask them to
  start ThorVision Desktop and connect the device there, then try again. Never
  ask for a device address.
- If the tool is unavailable, report its error.

Do not start, stop, select or restart a camera or preview, change its format,
prepare, activate, roll back or stop an analysis, read or write digital I/O,
use SSH, or deploy services. Run, stop, switch and delete are confirmed by the
user in ThorVision Desktop.
