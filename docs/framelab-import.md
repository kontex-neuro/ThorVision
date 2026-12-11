# FrameLab import

## What was imported

The `framelab/` directory is a snapshot of the standalone `framelab` repository at tag
`dev-v0.1.2` (commit `0725fe3`). It was imported in commit `6e401dc` and keeps the standalone
layout: `agent-bridge/` (Node/TypeScript MCP server and control panel), `packaging/`, `tools/`,
`skills/`, `provenance/`, `release-plan.json` and `build-package.py`. Its scripts expect
`framelab/` as their root directory.

## Its own workflows are inactive

`framelab/.github/workflows/*.yml` are the standalone repository's release workflows. GitHub only
runs workflows from the repository root `.github/`, so they do not run here. They are kept
unchanged for reference.

## Running its tests

Locally (Node 22 or newer; CI uses Node 24):

```sh
cd framelab/agent-bridge
npm ci
npm run build
npm test
```

In CI, the `framelab-tests` job in `.github/workflows/build.yml` runs the same three commands on
`ubuntu-latest` for the tag being published. The `build` and `github-release` jobs do not depend
on it.

## `THORVISION_FRAMELAB_KIT`

A CMake cache path, empty by default. When empty, the build and installer are unchanged. When set
to the directory of a built and verified standalone FrameLab kit, configuration checks that the
directory contains `release-manifest.json` and `reproduce.mjs` (and fails otherwise), and the
installer copies the kit into a `framelab/` directory. Intended for private installers only.

## Still open

- The desktop release flow (`.github/workflows/build.yml`) and the FrameLab release flow
  (`framelab/.github/workflows/publish.yml`) use the same tag patterns (`v*.*.*`, `dev-v*.*.*`),
  and each has its own `aggregate-versions.yml`. How the two flows share tags and version
  aggregation is not decided.
- The combined installer (desktop plus FrameLab kit built in one release) is not done.
- The libxvc submodule pin still points at `a12b172`, which lacks the FrameLab APIs, so the CI
  `build` job cannot succeed until the pin moves.
