# Use the FrameLab camera workspace

Start a fresh session in your coding agent and open the experiment project. Type `/thorvision-framelab` in Claude Code or `$thorvision-framelab` in Codex, or ask, “Open FrameLab.” The agent opens the camera workspace in Claude Code Desktop's side panel or in your browser, and replies with the link, a one-line device status and how to start an experiment. Keep the chat open while using the workspace.

## Preview a camera

In **Camera Grid**, choose a camera in a tile. The workspace previews up to two cameras. Choose **Focus** to enlarge a camera and **Back to grid** to return. Hiding or closing the tab releases its previews. Device capture, recording and active analyses continue.

## Prepare and run an analysis

1. Open **Analysis Profiles**. Choose the target under **Camera for this prompt**.
2. Choose a starter or **New analysis**, edit the request, and select **Copy for the Agent**. Paste it in the agent chat and ask it to prepare and test the analysis.
3. Review the agent's test result. To run the tested profile, open **Camera Grid** and select the version under **Analysis on this camera** on the intended tile. Choose **Review & run**, confirm the camera and version, and select **Run analysis**. Watch the processed preview to check the result on your scene.

## Use an area in an analysis

In **Camera Grid**, choose **Draw area** on a camera. Choose the rectangle, square or circle tool. Drag between opposite corners, or for a circle drag from its center outward. Drag inside a drawn area to move it, then select **Save area**. Each camera has its own area.

Choose **Zoom to area** to enlarge the saved region in the live preview or **Full frame** to see the entire image. Choose **Edit area** to change the region.

In **Analysis Profiles**, select the same camera and ask, “Use this camera’s saved area and track objects only when their centers are inside it. Prepare and test a new analysis version.” Each version uses the area it was prepared with. After editing an area, prepare a new version to apply the change.

While an analysis runs on a camera, its area shows **Area locked**: the running version keeps the area it was prepared with. To change the area, stop the analysis, edit the area and prepare a new version.

## If the workspace does not open

Restart the coding agent in your experiment folder, complete its normal trust or tool approval prompts, and ask it to check whether it discovered the FrameLab MCP server. If the workspace opens but the device is unavailable, connect the device and share the reported connection error with your ThorVision administrator. [Administrator time setup](TIME-SYNC.md)
