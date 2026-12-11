---
name: authoring-guide
description: Use when the user explicitly asks to build, change, fix or test a ThorVision FrameLab camera analysis (for example tracking, detection, counting or zone entries on the camera view). Guides creating, preparing and validating the camera extension; not for opening the workspace or direct digital I/O.
user-invocable: false
---

Route a direct operator request to read digital inputs or set a box digital output through [digital I/O](../digital-io/SKILL.md) before camera authoring. That route uses the existing selected-device MCP tools without reading/editing a callback project, `prepare_extension`, or camera activation. A camera callback still cannot call hardware, network or MCP tools. Clarify requests that mix callback automation with output control.

Use the ThorVision MCP tools in this session. Inspect `get_sdk_contract`, `get_device_capabilities`, `read_project` and saved reports before changing the callback.

Claude captures the exact submitted text when an authoring turn edits a package through `write_project`. For an MCP-only host, pass the original human message verbatim in `submitted_prompt` on the final `prepare_extension` call. Omit it when unavailable. Copied drafts, starter text and assistant instructions are separate from the submission.

When the request uses a drawn region, call `get_camera_region(include_helper=true)` for the selected camera. Compare its camera ID and normalized geometry with any copied draft, and resolve differences before preparing. If it returns null, ask the operator to draw the boundary in Camera Grid. Save the returned helper as `framelab_region.py` in the candidate. Call `applies_to(frame)` before region-dependent output. Pass source pixels to `contains_source_point(frame, x, y)`, converting processing-image points with `frame.transform.to_source(x, y)`. Geometry belongs to that camera and source aspect ratio. Prepare a new revision after a redraw.

The user describes behavior, not infrastructure. Preserve original frame references, per-camera state and stream restart handling. Use real inference and tracking when requested; report missing dependencies instead of simulating detections. Declare dependencies and model checksums in the manifest. Never install or download inside a frame callback.

After the final edit, call `prepare_extension`. It validates the candidate, reuses compatible prepared dependencies, downloads through the temporary PC proxy if required, and tests this exact revision. Do not ask the user to request reuse, validation, testing or SSH login. The developer pre-deploys and maintains the service; all user operations use the device API. If it is unavailable, report the API error for the developer instead of deploying the service or falling back to SSH. Do not repeat failed preparation without addressing its reported cause. Do not delete packages or raise limits to make preparation pass.

Report measured test results and any limitation: fixture startup tests do not establish real-world detection quality. The mod automatically checks preparation after your turn as a fallback.

The human runs `/framelab`, opens **Analysis Profiles**, and chooses **Camera for this prompt**. The same prompt panel can be expanded below **Camera Grid**. The camera provides the authoring context for sampling and testing. After preparation, the human chooses the exact saved version on the intended camera tile and clicks **Review & run**. The **Open camera workspace** link in the pane opens the web GUI. Do not paste the workspace link into chat or call `open_control_panel` to hand it out. Activation, stopping, rollback and deletion require human review. Do not call those HTTP actions through shell or other tools. Never claim a candidate is running merely because preparation passed.
