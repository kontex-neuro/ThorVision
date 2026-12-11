---
name: framelab
description: Preview and control up to two cameras in the native Claude Code Desktop sidebar. Open the web GUI from Desktop or Terminal.
disable-model-invocation: true
---

`/framelab` opens a native camera grid beside the Claude Code Desktop
conversation. **Open camera workspace** opens the separate web GUI and
provides the video view for Claude Code Terminal.
If you are reading this text, the native handler did not run in this
conversation, so the sidebar was **not** opened. Do not say or imply that it
opened.

Tell the user, briefly:

- The FrameLab sidebar is unavailable in this conversation because the native
  FrameLab mod is not running here.
- They can type `/framelab` again in a new Claude Code Desktop conversation in
  this workspace after the FrameLab plugin has loaded.
- A browser link to the camera workspace is available instead if they ask for
  it. It opens a separate browser tab, not the sidebar.

Do not call any tool for this command by default. Only if the user explicitly
asks for the browser link, call `open_control_panel` on the `framelab` MCP
server (`plugin:framelab:framelab`) once and give its session-local link,
labelled as a browser link to the camera workspace, not the sidebar. If that
tool is unavailable, report its error.

Do not start, stop, select or restart a camera or preview, change its format,
prepare, activate, roll back or stop an analysis, read or write digital I/O,
send the panel's HTTP mutation controls, use SSH, or deploy services.
