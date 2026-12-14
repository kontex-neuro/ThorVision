---
name: migrate
description: Explain the migration from the old ThorVision control plugin to ThorVision FrameLab.
disable-model-invocation: true
---

The workflow is now ThorVision FrameLab. Use the installed
`framelab@thorvision-experimental` plugin and `/framelab`, which brings the
FrameLab panel forward in ThorVision Desktop; camera preview and every FrameLab
control are there. This compatibility entry does not start a second
MCP server or duplicate the authoring hooks. Provider login and experiments stay
with the existing agent/workspace.
