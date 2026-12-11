# FrameLab release from production qml

This port starts directly at ThorVision Desktop commit `89a2868` (release 1.3.2,
with the shipped factory device updater). It does not merge the experimental
device-recording or FrameLab branch ancestry. The paired libxvc source is commit
`7eb0429` on `feature/framelab-api`.

The production QML files and visual assets are retained. This release introduces
no Assistant panel, processed-preview panel, device SSD dialogs or visual
redesign. Device recognition, camera source adoption, update planning and PC
FrameLab recording sidecars are native backend changes behind the existing GUI.
The standalone MCP/runtime and its existing agent-owned browser controls stay
independent of Qt; no native provider panel is wired into ThorVision.

## Source provenance

| Area | Source and disposition |
|---|---|
| Qt GUI and existing workflows | ThorVision Desktop 1.3.2 (89a2868), unchanged |
| MCP, agent-owned controls, CLI and setup recipe | Reviewed desktop donor 6a9d329; standalone MCP entrypoint remains independent of Qt |
| Background FrameLab API/events and PC sidecars | ExtensionClient and fragment/identity hooks from the FrameLab stack; no QML exposure |
| Device-aware updater | Shipped 1.3.2 factory device updater from 89a2868, unchanged; FrameLab connects only when its `discovered_device()` reports a modern device with FrameLab support |
| Camera/source support | Reviewed AIO fixes through bc32ea6, adapted to production GUI's immediate settings behavior |
| Recording filename fix | e4575dd / RecordingFilename helper; safe Windows filenames preserved |
| SDK reference | Canonical bytes from videoserver 30e9b82 AIO 0.1.5 archive SHA999d52cbbd5411b82e845b66b86bedbad0a1521efa5c537cbbc82d1f19c7416b; SDK0.1.0/protocol1/schema bf4f3a9b |
| libxvc | 7eb0429 on feature/framelab-api; FrameRef/MKV/sidecars, shared capture/endpoint and device-aware updater; no NVR recorder module |

Source copies retain donor provenance without importing their commit ancestry.
The old `feat/framelab` and `feature/device-aware-updater` branches/worktrees and
the previous private binary remain intact. This branch is local and unpublished.

## Build and test privately

Use the matching libxvc source via `THORVISION_LIBXVC_SOURCE`, the normal production
dependency toolchain and Qt6 WebSockets/Concurrent. `THORVISION_BUILD_FRAMELAB_CHECKS`
adds non-GUI API transport/reconnect and recording-filename fixtures. Existing
libxvc analytics/capture/camera/update fixtures exercise real MKV sidecars and
compatibility contracts. Run `python scripts/check_framelab_release_scope.py` to
verify the GUI/publishing boundary and excluded ancestry.

From agent-bridge, use locked dependencies and the existing standalone builder:
`node deployment/build.mjs --pack --skill-dir ABSOLUTE_SKILL_DIR`.
The resulting kit includes an immutable runtime archive and setup helpers. A
private desktop package can include that kit under `framelab/`; CMake accepts
`THORVISION_FRAMELAB_KIT` for this installation payload. Host registration is a
separate explicit setup action. Never copy provider credentials or personal
agent settings. The GUI does not start a provider or activate a callback.

## Qualification and future publication

The first launch and ordinary GUI checks belong to the operator. Build and
fixture passes do not establish camera rendering, PC recording, H.265 live
behavior, native Claude/MCP acceptance or production updater readiness. NVR
recording/configuration and hardware qualification remain separate; no AIO DIO
or FPGA flashing is introduced by this desktop feature.

Before publishing: review/merge this clean feature into qml, choose the desktop
release version, pin/package the corresponding libxvc artifact and standalone
runtime/skills, stage the verified kit in the existing installer build, and
complete operator/platform acceptance. Current publishing workflows are preserved;
their existing invocation must be updated deliberately to supply the kit before
claiming a self-contained FrameLab installer. No desktop tag, push, installer
publication or normal installation replacement is authorized in this pass.
