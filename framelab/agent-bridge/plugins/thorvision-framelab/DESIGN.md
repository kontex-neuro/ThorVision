# ThorVision FrameLab mod design

## Purpose and surface

A scientist types `/framelab` to open a camera grid beside their Claude Code Desktop conversation. They can watch up to two live cameras, choose capture formats and review an analysis in the native pane. **Open camera workspace** opens an additional web GUI on the same bridge. In Terminal, that link provides the live video.

Use ThorVision’s dark neutral work area, compact controls and large previews in the Desktop pane. Each tile keeps the camera name and format close to its image. Preview content retains its aspect ratio. Let Claude draw the pane frame, text and keyboard focus with its native controls. Put **Back to grid** below the focused preview.

## The pane

The title is **ThorVision FrameLab**. The native pane supports the following sequence.

1. Show connection progress while the pane obtains its session bridge through `open_control_panel`. On failure, show the cause and **Retry**. Strip session links and tokens from errors.
2. On Desktop, present the camera grid. Offer each camera’s full set of supported formats using selectors that fit the host’s option limit. A format selection is a draft until the operator confirms it.
3. Keep **Examples** and **Single camera tools** accessible from the preview workflow. The operator selects the analysis target and reviews the tested candidate before choosing **Run on camera**.
4. Keep **Open camera workspace** available for anyone who wants the web GUI. The terminal view supplies the link and leaves video rendering to the browser.

## Rules

- The Desktop pane owns subscriptions for its visible cameras. Closing a tile, entering Focus or closing the pane releases the previews that leave the view. The browser manages its own subscriptions. Keyboard focus can move into chat while a visible pane keeps watching.
- Only the exact `/framelab` command is handled. Opening never sends a prompt or starts a model turn.
- Repeated `/framelab` joins an in-flight launch, then focuses and reuses the same pane.
- No URL or token is written to chat. A pane that cannot open reports the reason in chat without a link.
- Dismissing the pane leaves no chat mode behind. Authoring and digital-I/O guidance depend only on what the message asks for.
- Device capture, recording and active analyses outlive preview viewers. A request to change a camera format follows the same device capability and recording checks on both surfaces.
