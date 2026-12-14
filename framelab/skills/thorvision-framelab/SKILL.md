---
name: thorvision-framelab
description: Bring up the ThorVision FrameLab view in ThorVision Desktop, author camera analysis with automatic preparation and testing, or read and control the selected device's digital I/O through MCP. Direct digital I/O does not require a camera callback package.
---

## Start

Run this when the user starts FrameLab (this skill with no request, or "open FrameLab"), and before the first request in a conversation where the panel is not open yet.

The FrameLab panel is in ThorVision Desktop, which also connects to the device. The FrameLab tools reach the device only through Desktop. Call `open_control_panel` (no arguments are needed); it brings the FrameLab view in ThorVision Desktop to the front and returns `{opened: true, where: "ThorVision Desktop"}`. Then call `get_control_status` to see whether Desktop is connected to the device.

Then reply with only the following:

**FrameLab is open** in ThorVision Desktop.

**New experiment**
1. In ThorVision Desktop, pick the camera in the FrameLab view. For a zone, draw the area on that camera there.
2. Tell me what to measure, for example: *"Count each time the mouse enters the area and show the count on the video."*
3. When I report a passing test, start that version on the camera in ThorVision Desktop and confirm it there.

If a tool answers "ThorVision Desktop is not running", ask the user to start ThorVision Desktop and connect the device there, then try again. If Desktop is not connected to the device, leave out **New experiment**. Never ask the user for a device address or IP; the tools take none. Add no tool names, versions, digests, paths or setup notes unless something failed. When the message already describes an experiment, open the panel this way, then continue with that request.

Use the workspace's FrameLab MCP tools, normally registered as `framelab`; the legacy `thorvision` registration exposes the same tools. Use one existing server, not a second registration. If tools are missing, read [references/setup.md](references/setup.md). If ThorVision Desktop is not running or not connected, the user starts it and connects the device there. Do not request device addresses, SSH credentials or deploy services as part of user-facing FrameLab work.

For reading digital inputs or controlling a selected device's digital outputs, read [direct digital I/O](references/digital-io.md). Use `get_digital_io` and `set_digital_outputs`; this route does not require a callback project, `read_project`, package preparation or camera activation.

The remaining instructions apply to camera-analysis packages. Inspect `get_sdk_contract`, `get_device_capabilities`, `read_project` and saved reports before editing.

FrameLab can retain the original message with the tested package version. In a standalone MCP session, pass the exact current human request verbatim as `submitted_prompt` on the final `prepare_extension` call after editing through `write_project`. Omit the argument when the original message is unavailable. Native Claude and managed bridge sessions capture the submitted message directly.

For a request involving a drawn region, the user picks the camera and draws the area in ThorVision Desktop. Read its saved boundary with `get_camera_region(include_helper=true)`. Compare the returned camera ID and geometry with any copied prompt. If they differ, confirm which boundary to use. A null region means the operator can draw one in ThorVision Desktop. Save the returned helper as `framelab_region.py` in the candidate with `write_project`. Check `applies_to(frame)` before using it. Convert processing-image points with `frame.transform.to_source(x, y)` and pass the resulting source pixels to `contains_source_point(frame, x, y)`. Saved versions keep their original geometry. Prepare a new revision after redrawing the boundary, and have the operator review it when the source aspect ratio changes.

Users describe behavior. Preserve original frame references, camera-specific tracker state, timestamps and stream-restart resets. Use real inference when requested; report missing dependencies instead of simulated detections. Declare required packages and verified model sources/checksums through the advertised SDK contract. Never download or install inside a frame callback. Keep existing `thorvision_sdk` imports and wire/schema identities; FrameLab is the feature name.

After the final edit, call `prepare_extension`. It validates the exact candidate, reuses compatible verified dependencies, downloads through the temporary PC proxy when necessary, and runs the device test. Users need not ask for reuse, validation or testing separately. Inspect failures before retrying. Do not delete packages, raise limits or overwrite passing identities to overcome a preparation failure.

Report the tested package digest, actual results and measurements. Fixture execution does not establish real-world detection accuracy. A prepared package may still be inactive.

Open the panel as in **Start** when it is not open yet. A running version keeps the area it was built with, so it is stopped before the area is redrawn, then a new version is prepared. `get_sample_frames` returns the frame ThorVision Desktop shows for the camera (the processed preview while an analysis runs); it never starts a capture.

Running, switching, stopping and deleting an analysis are confirmed by the user in ThorVision Desktop. After a test passes, have the user start the exact saved version on the intended camera in ThorVision Desktop and confirm it there; Stop and Delete are confirmed there too. A request to do one of these waits for the user's decision and reports it in plain words (done, declined, expired, stale or failed). Do not try to perform these changes through another tool or HTTP request.
