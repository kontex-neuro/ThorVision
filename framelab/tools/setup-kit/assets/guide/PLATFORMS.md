# Check Windows and macOS installation

The package manifest records the following platform checks. Consult the named reports in `payload/FrameLab/verification/` for the exact artifact and tools tested.

| Platform | Recorded status |
| --- | --- |
| Windows x64 | @WINDOWS@ |
| macOS Apple silicon | @MAC_ARM@ |
| macOS Intel | @MAC_X64@ |

## Check a new build

On Windows, open **FrameLab Setup.cmd**. On macOS, open **FrameLab Setup.command**. Use a test account for a **My user account** installation and a writable test experiment folder for **This project**. On macOS, download the ZIP through a browser so the Gatekeeper prompt for the unsigned launcher is part of the check, and record whether **Open Anyway** was needed.

1. Record the OS, architecture, Node.js version and coding agent. On Apple silicon, distinguish native arm64 from translated x64 execution.
2. Choose the agent and scope. Confirm the folder for a project install, then select **Install**. Record the result of local setup.
3. Open a fresh session in the experiment project and ask FrameLab to open the camera workspace. Record whether the host discovers the tools and the browser opens.
4. With a camera device available, optionally verify the connection and advancing video. Record these results separately from local installation.

For terminal equivalents, see [AI-INSTALL.md](AI-INSTALL.md).
