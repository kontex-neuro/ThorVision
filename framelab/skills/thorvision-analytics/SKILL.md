---
name: thorvision-analytics
description: Compatibility name for ThorVision FrameLab camera analysis and direct digital I/O. Follow the maintained thorvision-framelab skill and its digital-I/O reference.
---

This is the legacy entry point. Follow [thorvision-framelab](../thorvision-framelab/SKILL.md), which owns camera authoring, automatic preparation/testing, human review and direct digital I/O. For input reads or output control, read its [digital-I/O reference](../thorvision-framelab/references/digital-io.md); direct I/O does not require a callback project, preparation or camera activation. Use the existing `framelab` or legacy `thorvision` MCP registration; do not create a second server.

If the sibling skill is missing, obtain the matching FrameLab skill/runtime release from the developer or the same ai-skills repository. This alias does not authorize deployment, provider login changes, activation or deletion.
