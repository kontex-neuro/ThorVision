# ThorVision FrameLab mod design

## Purpose and surface

A scientist types `/framelab` in Claude Code to bring the FrameLab panel forward in ThorVision Desktop. The mod has no pane of its own. The human controls are in ThorVision Desktop:

- the **FrameLab panel** beside the camera settings: run, stop, switch, readings and the analysis area;
- the **FrameLab tools** dialog: describe your task, saved analyses and agent activity.

Run, stop, switch or delete requested by an agent appear in ThorVision Desktop as a request the user confirms there.

## Rules

- Only the exact `/framelab` command is handled. It calls `open_control_panel` and answers in chat; it never sends a prompt or starts a model turn.
- Repeated `/framelab` joins the request in flight.
- No URL or token is written to chat. If ThorVision Desktop is not running, the answer says so in the tool's own words.
- Authoring and digital-I/O guidance depend only on what the message asks for. The mod never calls a device tool itself.
