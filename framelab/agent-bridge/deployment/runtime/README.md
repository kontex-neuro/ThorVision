# ThorVision FrameLab standalone MCP

Native agents use this Node.js package to work with ThorVision FrameLab. It reaches the device only through ThorVision Desktop: start Desktop and connect the device there. The FrameLab panel is in Desktop; this package ships no WebUI. No PC Python environment, provider SDK bundle or source checkout is required after installation. Node.js 22+ and the chosen native agent are prerequisites. Agent sign-in stays with that agent.

The planned `@kontex/thorvision-framelab` 0.1.2 package contains the MCP implementation, a pinned npm shrinkwrap, SDK reference, portable authoring skill and hashed release manifest. It is a local development candidate. A new 0.1.2 runtime archive has not been built or qualified, and the package has not been published to npm.

After installation, run the package CLI using its absolute path:

```sh
node /path/to/installed/bin/thorvision-framelab.mjs setup --agent opencode --workspace /path/to/experiment
node /path/to/installed/bin/thorvision-framelab.mjs doctor --workspace /path/to/experiment --offline
```

`setup` supports opencode, gemini, claude and codex. It generates one `framelab` MCP registration, installs `thorvision-framelab` plus the thin `thorvision-analytics` alias in ~/.agents/skills (plus project .codex/skills copies for Codex), and saves .thorvision/workspace.json. Existing JSON settings and unrelated simple MCP tables are preserved. Old owned `thorvision` entries/managed Codex blocks migrate without a duplicate server. Changed or unowned FrameLab/ThorVision entries require review before any writes. Files are backed up; known managed skills can upgrade, while a different unmanaged skill requires review and --replace-skill. Existing OpenCode JSONC and ambiguous inline/root Codex MCP declarations require a manual merge. Setup never changes provider accounts, model selection or device services.

`doctor --offline` checks package files, starts the actual MCP subprocess and reads the SDK contract. Without --offline it also performs a read-only device capabilities request through the running ThorVision Desktop and checks SDK/protocol compatibility. It never prepares, activates or deletes packages. `--json` is accepted; diagnostic output is JSON in either mode.

Start your chosen agent from the configured workspace, trust that workspace if requested, sign in/select a model, and ask it to use thorvision-framelab. The agent calls open_control_panel to bring the FrameLab view in ThorVision Desktop to the front. The human reviews and confirms Run there after prepare_extension passes.

MCP communication uses stdio; diagnostic messages must not be written to stdout while serving. `serve` accepts --workspace / --camera, existing THORVISION_WORKSPACE / THORVISION_CAMERA settings, or the saved workspace record. Explicit CLI options win. A device address (`--device-url`, THORVISION_FRAMELAB_URL or THORVISION_EXTENSIONS_URL) is refused with a sentence asking the user to start ThorVision Desktop and connect the device there. The old `thorvision-mcp` CLI delegates to the canonical `thorvision-framelab` implementation; it does not start a second server. Runtime dependencies and model packages are prepared on the device through automatic preparation, validation and testing, with supported downloads through a temporary PC proxy. Original recordings and model datasets are not shipped in this package.

For upgrades, install another immutable runtime prefix and rerun setup for each workspace. Previous versions remain available for rollback. No automatic update, provider login, model request, Git push or device restart occurs.

Windows fresh-install tests and other platform status belong to the accompanying release verification report. The portable source/config format does not establish native macOS validation.
