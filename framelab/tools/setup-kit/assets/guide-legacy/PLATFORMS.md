# Check Windows and macOS installation

The installer uses shared Node.js code. These are the original package's platform declarations:

| Platform | Recorded status |
| --- | --- |
| Windows x64 | @WINDOWS@ |
| macOS Apple silicon | @MAC_ARM@ |
| macOS Intel | @MAC_X64@ |

Collection checks file integrity and generates guides. It does not run an installation on any platform. Read the original `payload/FrameLab/verification/` reports for the exact tested artifact and tools. Do not transfer a historical result to changed code or another operating system.

## Windows

Open PowerShell in the extracted handoff folder. Check `node --version` and `npm --version`. Supply an absolute project path, then run the command in `AI-INSTALL.md`. Check the installer's exit result and the host's actual tool discovery after restart.

## macOS

Open Terminal in the extracted handoff folder. Record `sw_vers` and `uname -m`. Check Node's execution architecture:

```text
node -p "JSON.stringify({platform:process.platform,arch:process.arch,node:process.version})"
```

Use native arm64 Node for an Apple silicon qualification. Record translated x64 execution separately. Check `npm --version` and the chosen agent's version. Use an absolute `/Users/...` workspace and the same Node installer command in `AI-INSTALL.md`.

For a first native qualification, use a fresh test home, prefix, and workspace through the existing `--home` and `--prefix` flags. Omit `--check-device` for the isolated local check. For the Claude mod, isolate its configuration through the installer's `--claude-config-dir` flag. Check repeated installation, MCP handshake, SDK access, WebUI assets, and configuration preservation. Verify real host tool discovery separately.

Run the read-only device check with `--check-device` when a device is connected. Open the panel to verify advancing video when requested. Record camera preview and callback activation separately from setup. Never mark macOS verified solely because Windows checks pass.
