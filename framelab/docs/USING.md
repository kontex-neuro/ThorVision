# Use FrameLab after installation

FrameLab's controls are in ThorVision Desktop, which also connects to the camera device. Start ThorVision Desktop and connect the device there. Then start a fresh session in your coding agent and open your experiment project. Type `/thorvision-framelab` in Claude Code or `$thorvision-framelab` in Codex, or ask, “Open FrameLab.” The agent brings the FrameLab panel forward in ThorVision Desktop and replies with a one-line device status and how to start an experiment. [Install FrameLab](SETUP.md)

## Where things are in ThorVision Desktop

- The **FrameLab panel**, beside the camera settings: run, stop and switch an analysis, its readings, and the analysis area.
- The **FrameLab tools** dialog: describe your task, saved analyses and agent activity.

Run, stop, switch or delete requested by the agent appear in ThorVision Desktop as a request you confirm there.

## Prepare and review an analysis

1. In ThorVision Desktop, pick the camera in the FrameLab panel.
2. Describe your task, such as tracking the animal, in the agent chat or under "describe your task" in the **FrameLab tools** dialog. Ask the agent to prepare and test the new version.
3. Review the result. Run the tested version from the FrameLab panel and confirm it there. Watch the processed preview to judge the result.

## Use a saved camera area

Draw the analysis area on the camera in the FrameLab panel. When preparing an analysis, ask the agent to use that camera's saved area. After moving or resizing the area, prepare a new version to use the updated boundary. A running analysis keeps the area it was prepared with: stop it to change the area. [Using FrameLab](../tools/setup-kit/assets/distribution/USE-FRAMELAB.md)

## Check device capacity and clock

FrameLab reads the device's advertised analysis capacity and clock readiness. Older devices may omit time status. The device needs a reasonably correct clock for external HTTPS certificates and useful UTC timestamps. A site administrator can configure a laboratory time source or the native Windows Time service for a directly connected PC. [Time synchronization](../tools/setup-kit/assets/distribution/TIME-SYNC.md)
