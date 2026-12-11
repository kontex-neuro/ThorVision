# Use FrameLab after installation

Start a fresh session in your coding agent and open your experiment project. Type `/thorvision-framelab` in Claude Code or `$thorvision-framelab` in Codex, or ask, “Open FrameLab.” The agent opens the camera workspace in Claude Code Desktop's side panel or in your browser, and replies with the link, a one-line device status and how to start an experiment. Keep the chat open while using the workspace. [Install FrameLab](SETUP.md)

## Preview cameras

**Camera Grid** shows up to two cameras. On first open it displays available running cameras. On later visits it restores saved preview slots when those cameras are available and running. Choose a camera in a tile to change its preview. Selecting an idle camera can start capture on a supported AIO.

Use **Format** on a tile to review the resolution, frame rate and codec. Choose **Focus** to enlarge a camera or **Back to grid** to return. Hiding or closing the browser tab releases that viewer's previews. Other viewers, device capture, recording and active analyses can continue.

## Prepare and review an analysis

1. Open **Analysis Profiles** and choose a target under **Camera for this prompt**.
2. Choose a starter such as **Track the animal**, or choose **New analysis**. Edit the request, select **Copy for the Agent**, and paste it into the agent chat. Ask the agent to prepare and test the new version.
3. Review the result. To use it on the camera, open **Camera Grid**, select the tested version under **Analysis on this camera**, and choose **Review & run**. Check the camera and version in the review, then choose **Run analysis**. Watch the processed preview to judge the result.

## Use a saved camera area

Choose **Draw area** on a camera tile and select the rectangle, square or circle tool. Drag the opposite corners on the still frame, or for a circle drag from its center outward. Drag inside the area to move it, then select **Save area**. Choose **Zoom to area** to inspect it in the live preview and **Full frame** to return. **Edit area** opens the whole image for drawing.

When preparing an analysis, ask the agent to use that camera's saved area. After moving or resizing the area, prepare a new version to use the updated boundary. While an analysis runs on a camera, its area shows **Area locked** because the running version keeps the area it was prepared with. Stop the analysis to change it. [Camera workspace guide](../tools/setup-kit/assets/distribution/USE-FRAMELAB.md)

## Check device capacity and clock

FrameLab reads the device's advertised analysis capacity and clock readiness. Older devices may omit time status. The device needs a reasonably correct clock for external HTTPS certificates and useful UTC timestamps. A site administrator can configure a laboratory time source or the native Windows Time service for a directly connected PC. [Time synchronization](../tools/setup-kit/assets/distribution/TIME-SYNC.md)
