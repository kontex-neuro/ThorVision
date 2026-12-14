# Use FrameLab

FrameLab's controls are in ThorVision Desktop, which also connects to the camera device. No device address is needed.

Start ThorVision Desktop and connect the device there. Then start a fresh session in your coding agent and open the experiment project. Type `/thorvision-framelab` in Claude Code or `$thorvision-framelab` in Codex, or ask, “Open FrameLab.” The agent brings the FrameLab panel forward in ThorVision Desktop and replies with a one-line device status and how to start an experiment.

## Where things are in ThorVision Desktop

- The **FrameLab panel**, beside the camera settings: run, stop and switch an analysis, its readings, and the analysis area.
- The **FrameLab tools** dialog: describe your task, saved analyses and agent activity.

Run, stop, switch or delete requested by the agent appear in ThorVision Desktop as a request you confirm there.

## Prepare and run an analysis

1. In ThorVision Desktop, pick the camera in the FrameLab panel.
2. Describe your task in the agent chat, or under "describe your task" in the **FrameLab tools** dialog. Ask the agent to prepare and test the analysis.
3. Review the agent's test result. Run the tested analysis from the FrameLab panel and confirm it there. Watch the processed preview to check the result on your scene.

## Use an area in an analysis

Draw the analysis area on the camera in the FrameLab panel. Each camera has its own area. Then ask the agent, “Use this camera’s saved area and track objects only when their centers are inside it. Prepare and test a new analysis version.” Each version uses the area it was prepared with.

While an analysis runs on a camera, the running version keeps the area it was prepared with. To change the area, stop the analysis, redraw the area and prepare a new version.

## If FrameLab does not open

If the agent answers that ThorVision Desktop is not running, start ThorVision Desktop, connect the device there and try again. Otherwise restart the coding agent in your experiment folder, complete its normal trust or tool approval prompts, and ask it to check whether it discovered the FrameLab MCP server. If ThorVision Desktop is connected but the device reports an error, share that error with your ThorVision administrator. [Administrator time setup](TIME-SYNC.md)
