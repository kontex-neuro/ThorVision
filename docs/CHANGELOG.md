# Changelog

All notable changes to ThorVision will be documented in this file.

The format is based on Keep a Changelog, and this project uses strict SemVer release tags.

## [Unreleased]

### Added

- **FrameLab** panel beside the camera settings: see what runs on each camera, run, switch or stop an analysis, and set the Area of Interest (AOI) on the video, with scroll-to-zoom while drawing.
- **FrameLab tools** (View menu): describe a task for your agent, manage saved analyses, and see what your agent did.
- AI agents now reach the device through ThorVision Desktop. Run, switch, stop and delete requested by an agent wait for your confirmation in Desktop.

### Fixed

- Camera streams start one at a time, which avoids a freeze at start on some graphics drivers.

## [v1.3.2]

### Changed

- **Check for Device Updates** asks whether an older device is an AIO or an NVR when it cannot identify itself. Selecting a model shows the matching update. **Update Now** starts installation.
- The **This is an AIO** and **This is an NVR** buttons have equal widths and more space around their labels.
- Desktop can upgrade a factory AIO running videoserver 0.1.3 directly to a later compatible release. It installs the updater supplied with that release first and verifies the device type, updater version and readiness before sending videoserver.

### Fixed

- Windows and macOS installers include the video preview plugin that Desktop needs to open its main window.
- If an upgrade stops after ThorUpdateServer restarts, Desktop reads the device identity from the new updater on the next check, even while the old videoserver is running.
- When a factory device has no matching migration package, Desktop identifies the selected model in the message. Selecting NVR cannot offer an AIO package.

## [v1.3.1]

### Changed

- Windows installers are now digitally signed.

## [v1.3.0]

### Added

- Added H.265 video streaming support.
- Added a device-server firmware update workflow with compatibility checks, progress and log views, and recovery handling.
- Added automatic discovery and export of Kontex Conan recipes from the application's declared dependencies.

### Changed

- Upgraded libxvc to 0.4.0 and xdaqmetadata to 0.3.1.

## [v1.2.2]

### Changed

- Added CI/CD release publication for ThorVision installers.

## [v1.2.1]
