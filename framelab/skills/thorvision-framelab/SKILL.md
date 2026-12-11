---
name: thorvision-framelab
description: Open the ThorVision FrameLab camera panel, author camera analysis with automatic preparation and testing, or read and control the selected device's digital I/O through MCP. Direct digital I/O does not require a camera callback package.
---

## Start

Run this when the user starts FrameLab (this skill with no request, or "open FrameLab"), and before the first request in a conversation where the panel is not open yet.

Open the panel first. If you can open web pages in a built-in browser pane (for example the Browser pane in Claude Code Desktop), call `open_control_panel` and open its `url` there. Otherwise, or if the pane fails, call `open_control_panel` with `open_browser: true`.

Then reply with only the following, filling in `url` and `device` from the result:

**FrameLab is open** in the side panel. [Open FrameLab](url) works while this chat stays open.

**Device:** device

**New experiment**
1. In FrameLab, open **Show analysis prompts** and pick the camera under **Camera for this prompt**. For a zone, click **Draw area** on that camera (rectangle, square or circle).
2. Tell me what to measure, for example: *"Count each time the mouse enters the area and show the count on the video."*
3. When I report a passing test, choose that version on the camera and click **Review & run**.

Write "in your browser" when it opened there. If `opened` is false and no pane shows the panel, begin with "Open the link to start." instead. If the device is not reachable, leave out **New experiment**. Add no tool names, versions, digests, paths or setup notes unless something failed. When the message already describes an experiment, open the panel this way, then continue with that request.

Use the workspace's FrameLab MCP tools, normally registered as `framelab`; the legacy `thorvision` registration exposes the same tools. Use one existing server, not a second registration. If tools are missing, read [references/setup.md](references/setup.md). An unavailable device API belongs to the developer deployment owner; do not request device SSH credentials or deploy services as part of user-facing FrameLab work.

For reading digital inputs or controlling a selected device's digital outputs, read [direct digital I/O](references/digital-io.md). Use `get_digital_io` and `set_digital_outputs`; this route does not require a callback project, `read_project`, package preparation or camera activation.

The remaining instructions apply to camera-analysis packages. Inspect `get_sdk_contract`, `get_device_capabilities`, `read_project` and saved reports before editing.

FrameLab can retain the original message with the tested package version. In a standalone MCP session, pass the exact current human request verbatim as `submitted_prompt` on the final `prepare_extension` call after editing through `write_project`. Omit the argument when the original message is unavailable. Native Claude and managed bridge sessions capture the submitted message directly.

For a request involving a drawn region, choose the camera in **Camera for this prompt**. Read its saved boundary with `get_camera_region(include_helper=true)`. Compare the returned camera ID and geometry with any copied prompt. If they differ, confirm which boundary to use. A null region means the operator can draw one in Camera Grid. Save the returned helper as `framelab_region.py` in the candidate with `write_project`. Check `applies_to(frame)` before using it. Convert processing-image points with `frame.transform.to_source(x, y)` and pass the resulting source pixels to `contains_source_point(frame, x, y)`. Saved versions keep their original geometry. Prepare a new revision after redrawing the boundary, and have the operator review it when the source aspect ratio changes.

Users describe behavior. Preserve original frame references, camera-specific tracker state, timestamps and stream-restart resets. Use real inference when requested; report missing dependencies instead of simulated detections. Declare required packages and verified model sources/checksums through the advertised SDK contract. Never download or install inside a frame callback. Keep existing `thorvision_sdk` imports and wire/schema identities; FrameLab is the feature name.

After the final edit, call `prepare_extension`. It validates the exact candidate, reuses compatible verified dependencies, downloads through the temporary PC proxy when necessary, and runs the device test. Users need not ask for reuse, validation or testing separately. Inspect failures before retrying. Do not delete packages, raise limits or overwrite passing identities to overcome a preparation failure.

Report the tested package digest, actual results and measurements. Fixture execution does not establish real-world detection accuracy. A prepared package may still be inactive.

Open the panel as in **Start** when it is not open yet. Keep the owning agent session open while using it. Areas can be dragged to a new position. An area is locked while its camera runs an analysis: a running version keeps the area it was built with, so stop it before redrawing, then prepare a new version. The camera grid shows up to two previews. Each tile has its own camera and format. Selecting or focusing a tile only changes what the user sees, except that explicitly choosing an idle camera may start capture on a supported device.

For analysis, open **Analysis Profiles** and choose **Camera for this prompt**. After a test passes, have the user choose the exact saved version in **Camera Grid** on the intended tile and click **Review & run**. Each tile has a reviewed **Stop** control. **Analysis Profiles** offers reviewed deletion. Do not execute the panel’s HTTP mutations through another tool. Closing a preview releases that viewer’s frame requests. Device capture, recording and active analyses continue.
