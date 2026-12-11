# Changelog

Each release needs a `## [vX.Y.Z]` section here before its tag is pushed. The publish workflow copies that section into the release's `manifest.json` and its GitHub Release.

## [v0.1.2]

First release with installers.

- Windows x64 installer and macOS disk image for Apple silicon. Both include the Node.js runtime that FrameLab uses, so you need no separate Node.js installation.
- FrameLab Setup connects FrameLab to Codex or Claude Code, for one project or for your user account.
- With FrameLab, you preview a ThorVision camera, prepare an analysis with your coding agent, and review the result before running it on the camera.
- Type `/thorvision-framelab` in Claude Code to open the camera workspace in the side panel or your browser. The reply shows the link, a one-line device status and how to start an experiment.
- Draw rectangle, square or circle areas, and drag an area to move it. An area is locked while its camera runs an analysis, so the drawing always matches the area that analysis uses.
