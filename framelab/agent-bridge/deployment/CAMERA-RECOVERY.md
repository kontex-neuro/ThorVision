# Camera connection and analysis recovery

Historical: this describes the local controller and WebUI that the bridge no longer ships.
Camera connection, preview and the review of Run, Stop and Delete are now in ThorVision Desktop.

The local controller owns camera selection and preview transport. The WebUI and
Claude mod use the same connection and analysis status. Discovery, preview
availability, and a saved analysis fault describe different conditions.

Connecting one camera selects it for preview. With multiple cameras the operator
chooses one. Disconnecting a camera clears its preview; an analysis assigned to
its old identity remains available for reviewed stopping. A newly discovered
identity does not inherit an analysis automatically.

Preview connections recover from closure and from connections that remain open
without valid frames. Camera changes invalidate previous socket callbacks,
pending image responses and cached frames. A transport retry never activates or
restarts a callback package.

A stopped or faulted analysis has a separate restart control. It reviews the
exact saved active digest, current camera and revision through the existing
apply operation. Current-runtime readiness is required. The current empty-config
test contract prevents restarting a saved nonempty configuration through this
shortcut; the UI explains that restriction instead of replacing configuration.
An unrelated project candidate remains separate from the saved analysis.

## Interface boundary

The additive, versioned `recovery` object in the local control snapshot describes
camera discovery, preview progress and analysis state. This does not change the
device API, SDK, callback sandbox or provider authentication. It uses the existing
camera catalog, activation state, package readiness, preview WebSocket and
reviewed apply/stop contracts. A broad API redesign is unnecessary for these
client recovery changes.

Local frame responses include the source camera identity: URL-encoded in
`X-Frame-Camera` for JPEG responses and as `frame.camera` in JSON responses.
Clients verify that identity as well as their local selection generation before
displaying a frame. A response from a superseded selection cannot repaint the
current camera view.

A camera listed by discovery is not proof of fresh frames. Preview retry cannot
repair a broken device capture or frame-ingest implementation. Device runtime
raw-preview support remains a prerequisite. The device's analysis source timeout
and its policy of retaining faulted analyses are unchanged.

Restart the owning Claude/MCP session after installing a new local runtime and
mod. An already running Node process retains its loaded controller code. Keep
provider login, device settings and callback packages in their existing owners.
