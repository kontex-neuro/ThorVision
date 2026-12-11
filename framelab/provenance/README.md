# Provenance and qualification records

These JSON files are evidence. Each record applies only to the exact archive
hashes it names; a later build never inherits an earlier result. Files stay at
their recorded paths because `release-plan.json`, the docs and historical
handoffs link to them. `node tools/check-release-metadata.mjs` fails if a record
named by the release plan is missing.

## Current PC development build

- `framelab-0.1.0-area-zoom-visibility-qualification.json`: Windows x64 and
  Apple silicon install/repeat install, browser and live AIO 0.1.17 checks for
  runtime archive `73b8fdf6…`. Referenced by
  `release-plan.json` → `currentPcDevelopmentBuild.qualificationRecord`.

## Device releases (device provisioning, not PC setup)

- `framelab-aio-0.1.11-dev-publication.json`
- `framelab-aio-0.1.12-dev-publication.json` (release plan `pairedDeviceRelease`)

## Workspace history

- `workspace-baseline.json`: version, origin and integrity of the imported baseline.
- `version-reset-0.1.0.json`, `command-interface-changes.json`,
  `authoring-guide-rename.json`: recorded project-wide changes.

## Historical 0.1.0 candidates

Superseded; retained unchanged.

- Installation records: `framelab-0.1.0-installation.json`,
  `framelab-0.1.0-candidate3-installation.json` … `candidate9-installation.json`.
- Qualification records: `framelab-0.1.0-candidate9-qualification.json` …
  `candidate17-qualification.json`, plus `candidate15-handoff-qualification.json`.
  Candidates 16 and 17 are still referenced by top-level release-plan fields.
- `framelab-0.1.0-candidate9-agent-handoff.json`.

Setup instructions for candidate 10 are in [docs/history](../docs/history/).

New records: add a file named `framelab-VERSION-BUILDNAME-qualification.json`
here and point `release-plan.json` at it. Do not edit an existing record to
describe different bytes.
