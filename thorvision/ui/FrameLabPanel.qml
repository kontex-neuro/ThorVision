import QtQuick
import QtQuick.Controls.Fusion
import QtQuick.Layouts

import App.Theme 0.1

// FrameLab side panel for the camera selected in CameraModel. Follows
// framelab/agent-bridge/PRODUCT.md: camera and connection, four readings, any problem in the
// device's own words, any change waiting for confirmation, the next step, and one list of what
// can run on this camera. Wording and state choices mirror control-ui/app.js.
// No digests, revisions or paths are shown, except inside device error text.
Rectangle {
    id: panel

    color: Colour.framelab_panel

    // ---------------------------------------------------------------- selected camera

    readonly property var camera_item: CameraModel.rowCount > 0 && CameraModel.selected_camera_index >= 0 ? CameraModel.get(CameraModel.selected_camera_index).camera_item : null
    readonly property string camera_id: camera_item ? camera_item.stable_id : ""
    readonly property string camera_name: camera_item ? camera_item.name : ""
    readonly property bool camera_live: camera_item ? camera_item.streaming : false

    readonly property var cam_state: camera_state(FrameLab.state, camera_id)
    readonly property var active_info: cam_state.active ? cam_state.active : null
    readonly property string active_digest: active_info && active_info.digest ? active_info.digest : ""
    readonly property string previous_digest: cam_state.previous && cam_state.previous.digest ? cam_state.previous.digest : ""
    readonly property var run_info: cam_state.run ? cam_state.run : ({})
    readonly property var fault: cam_state.fault ? cam_state.fault : (run_info.fault ? run_info.fault : null)
    // A camera id from a USB port path: saved analyses belong to the port, not the camera.
    readonly property bool usb_port: camera_id.indexOf("/dev/v4l/by-path/") === 0
    // "none", "starting", "running", "stopped" or "faulted" (app.js analysisRecovery).
    readonly property string analysis_state: {
        if (!active_info)
            return "none";
        const s = run_info.state || "";
        if (s === "starting" || s === "running")
            return s;
        return fault ? "faulted" : "stopped";
    }

    // ---------------------------------------------------------------- the new analysis

    // Test started from this panel (FrameLab.test_package does not pass the gateway).
    property string local_test_digest: ""
    property string local_test_stage: ""  // "testing", "checking", "tested" or "failed"
    property string local_test_message: ""

    readonly property var gateway_analysis: FrameLabGateway.new_analysis
    readonly property string na_digest: gateway_analysis.digest ? gateway_analysis.digest : ""
    readonly property var na_package: find_package(FrameLab.packages, na_digest)
    readonly property string na_name: describe(na_digest, gateway_analysis.name ? gateway_analysis.name : "").name
    readonly property string na_stage: {
        let stage = gateway_analysis.stage ? gateway_analysis.stage : "";
        if (na_digest !== "" && local_test_digest === na_digest && local_test_stage !== "")
            stage = local_test_stage === "checking" ? "testing" : local_test_stage;
        if (stage === "uploaded" && na_package && na_package.ready === true)
            stage = "tested";
        return stage;
    }
    readonly property string na_message: na_digest !== "" && local_test_digest === na_digest && local_test_stage === "failed" ? local_test_message : (gateway_analysis.message ? gateway_analysis.message : "")
    // Not on this camera now and not its previous analysis (app.js freshCandidate).
    readonly property bool na_fresh: na_digest !== "" && na_digest !== active_digest && na_digest !== previous_digest
    readonly property bool na_testing: na_stage === "testing"
    readonly property bool na_failed: na_stage === "failed" && (na_fresh || !(na_package && na_package.ready === true))
    readonly property bool na_ready: na_fresh && na_stage === "tested"
    readonly property bool na_untested: na_fresh && na_stage === "uploaded"

    // ---------------------------------------------------------------- changes

    // Change started in this panel, waiting for confirmation:
    // {action: "apply" | "stop", kind: "run" | "switch" | "stop", camera, digest}.
    property var local_change: null
    // Confirmed change sent with FrameLab.apply/stop, until the device state shows it.
    property var running_change: null
    // Agent proposal confirmed here, until Proposals reports its outcome.
    property string confirmed_proposal: ""
    // A failed action, in the device's words.
    property string notice: ""
    // Selection in "Analysis on this camera"; undefined = what runs now.
    property var pick: undefined

    readonly property var proposal: FrameLabProposals.pending.length > 0 ? FrameLabProposals.pending[0] : null
    readonly property bool confirming: local_change !== null || proposal !== null
    readonly property bool switching: running_change !== null || confirmed_proposal !== ""
    readonly property bool locked: FrameLab.busy || FrameLabGateway.job_open || confirming || camera_id === ""

    // Rebuilt only when its content changes, so a state poll does not recreate the list (and
    // take keyboard focus away from it). See refresh_entries().
    property var entries: []
    readonly property string chosen: pick !== undefined && pick !== null && has_entry(entries, pick) ? pick : active_digest
    readonly property bool selection_changed: chosen !== active_digest

    readonly property var readings: build_readings()
    readonly property var problem: build_problem()
    readonly property var step: build_step()
    readonly property var confirmation: build_confirmation()

    onCamera_idChanged: {
        pick = undefined;
        notice = "";
        refresh_entries();
    }
    Component.onCompleted: {
        refresh_entries();
        refresh_area();
    }

    function refresh_entries() {
        // Read from the source, not from bindings that may not have updated yet.
        const s = camera_state(FrameLab.state, camera_id);
        const active = s.active && s.active.digest ? s.active.digest : "";
        const name = s.active && s.active.name ? s.active.name : "";
        const next = build_entries(FrameLab.packages, active, name);
        if (JSON.stringify(next) !== JSON.stringify(entries))
            entries = next;
    }

    // ---------------------------------------------------------------- helpers

    function camera_state(state, id) {
        const cameras = state ? state.cameras : undefined;
        return cameras && id !== "" && cameras[id] ? cameras[id] : ({});
    }

    function find_package(packages, digest) {
        if (!packages || !digest)
            return null;
        for (let i = 0; i < packages.length; ++i) {
            if (packages[i].digest === digest)
                return packages[i];
        }
        return null;
    }

    function ago(seconds) {
        if (!seconds)
            return "";
        const minutes = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
        if (minutes < 1)
            return qsTr("just now");
        if (minutes < 60)
            return qsTr("%1 min ago").arg(minutes);
        if (minutes < 60 * 24)
            return qsTr("%1 h ago").arg(Math.round(minutes / 60));
        return qsTr("%1 d ago").arg(Math.round(minutes / 60 / 24));
    }

    // {name, note} in the scientist's words: the analysis name, its version and when it was tested.
    function describe(digest, fallback) {
        const item = find_package(FrameLab.packages, digest);
        const manifest = item && item.manifest ? item.manifest : ({});
        const when = ago(item && item.report ? item.report.time : 0);
        const parts = [];
        if (manifest.version)
            parts.push(qsTr("version %1").arg(manifest.version));
        if (when)
            parts.push(qsTr("tested %1").arg(when));
        return {
            name: manifest.name || fallback || qsTr("Analysis"),
            note: parts.join(" · ")
        };
    }

    function camera_display_name(id) {
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id === id)
                return item.name;
        }
        return qsTr("the disconnected camera");
    }

    function select_camera(id) {
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id === id) {
                CameraModel.selected_camera_index = i;
                return;
            }
        }
    }

    function has_entry(list, digest) {
        for (let i = 0; i < list.length; ++i) {
            if (list[i].digest === digest)
                return true;
        }
        return false;
    }

    // "No analysis", the running analysis if it is not ready, and every analysis marked ready.
    function build_entries(packages, active, active_name) {
        const list = [
            {
                digest: "",
                title: qsTr("No analysis"),
                note: qsTr("The camera shows its plain video.")
            }
        ];
        const ready = [];
        for (let i = 0; packages && i < packages.length; ++i) {
            if (packages[i].ready === true && packages[i].digest)
                ready.push(packages[i].digest);
        }
        if (active !== "" && ready.indexOf(active) < 0) {
            const current = describe(active, active_name);
            list.push({
                digest: active,
                title: current.name,
                note: current.note
            });
        }
        for (let j = 0; j < ready.length; ++j) {
            const d = describe(ready[j], "");
            list.push({
                digest: ready[j],
                title: d.name,
                note: d.note
            });
        }
        return list;
    }

    function entry_note(entry) {
        if (entry.digest !== active_digest)
            return entry.note;
        if (entry.digest !== "")
            return qsTr("%1 · on camera").arg(readings[2].word);
        return entry.note.length > 0 ? qsTr("On camera now. %1").arg(entry.note) : qsTr("On camera now.");
    }

    // Four readings that never merge: camera, video, the running analysis, the new analysis.
    function build_readings() {
        const has_camera = camera_id !== "";
        const camera = has_camera ? {
            kind: "ok",
            word: qsTr("Detected")
        } : {
            kind: "warn",
            word: qsTr("Not detected")
        };
        const video = !has_camera ? {
            kind: "none",
            word: qsTr("No video")
        } : camera_live ? {
            kind: "ok",
            word: qsTr("Live")
        } : {
            kind: "none",
            word: qsTr("Connecting")
        };
        let analysis;
        if (!has_camera)
            analysis = {
                kind: "none",
                word: qsTr("Unknown")
            };
        else if (analysis_state === "running")
            analysis = run_info.below_target ? {
                kind: "warn",
                word: qsTr("Running · below target")
            } : {
                kind: "ok",
                word: qsTr("Running")
            };
        else if (analysis_state === "starting")
            analysis = {
                kind: "busy",
                word: qsTr("Starting")
            };
        else if (analysis_state === "faulted")
            analysis = {
                kind: "bad",
                word: qsTr("Stopped after a fault")
            };
        else if (analysis_state === "stopped" && !usb_port)
            analysis = {
                kind: "warn",
                word: qsTr("Stopped")
            };
        else
            analysis = {
                kind: "none",
                word: qsTr("None running")
            };
        let candidate;
        if (na_testing)
            candidate = {
                kind: "busy",
                word: qsTr("Testing…")
            };
        else if (na_failed)
            candidate = {
                kind: "bad",
                word: qsTr("Failed")
            };
        else if (na_ready)
            candidate = {
                kind: "ready",
                word: qsTr("Passed test")
            };
        else if (na_fresh)
            candidate = {
                kind: "todo",
                word: qsTr("Not tested")
            };
        else
            candidate = {
                kind: "none",
                word: qsTr("None waiting")
            };
        return [camera, video, analysis, candidate];
    }

    // A problem is always shown in the device's own words, with a request to hand to the agent.
    function build_problem() {
        if (notice !== "")
            return {
                title: qsTr("That didn’t go through"),
                lead: "",
                message: notice,
                request: qsTr("An action in the FrameLab panel did not go through. The error was: %1 Please check what is wrong and tell me what to do next.").arg(notice),
                error: true,
                from_step: false
            };
        if (camera_id !== "" && na_failed)
            return {
                title: qsTr("That didn’t work"),
                lead: active_info ? qsTr("The current analysis stays on this camera.") : qsTr("No analysis is running on this camera."),
                message: na_message,
                request: qsTr("The last test on the camera failed with this error: %1 Please fix the analysis and test it again.").arg(na_message),
                error: true,
                from_step: true
            };
        if (camera_id !== "" && (analysis_state === "faulted" || analysis_state === "stopped") && fault) {
            const text = fault.message ? fault.message : JSON.stringify(fault);
            const name = describe(active_digest, active_info && active_info.name ? active_info.name : "").name;
            const saved = fault.time ? qsTr("Saved by the device on %1.").arg(new Date(fault.time * 1000).toLocaleString()) : "";
            return {
                title: usb_port ? qsTr("Saved analysis for this USB port") : qsTr("Previous analysis stopped after a fault"),
                lead: saved,
                message: text,
                request: qsTr("The analysis %1 stopped with this fault: %2 Please find the cause, fix the analysis and test it again.").arg(name).arg(text),
                error: !usb_port,
                from_step: false
            };
        }
        return null;
    }

    // The next step: one title and one sentence (app.js guide).
    function build_step() {
        if (camera_id === "")
            return CameraModel.rowCount > 0 ? {
                title: qsTr("Choose a camera"),
                message: qsTr("Choose a camera in the camera list.")
            } : {
                title: qsTr("No camera detected"),
                message: qsTr("Connect a camera to continue.")
            };
        if (na_testing)
            return {
                title: qsTr("Testing on the camera…"),
                message: qsTr("The result appears here when the test is finished.")
            };
        if (switching)
            return {
                title: qsTr("Switching the camera…"),
                message: qsTr("The live video shows the change when it is done.")
            };
        if (na_failed)
            return {
                title: qsTr("That didn’t work"),
                message: na_message
            };
        if (na_ready) {
            const report = na_package && na_package.report ? na_package.report : ({});
            const frames = report.frames !== undefined && report.frames !== null ? report.frames : qsTr("the");
            return {
                title: qsTr("New analysis ready"),
                message: qsTr("%1 passed a test run on %2 sample frames. Run it, then check the result in the live video.").arg(na_name).arg(frames)
            };
        }
        if (na_untested)
            return {
                title: qsTr("New analysis not tested yet"),
                message: qsTr("Test it on the camera before running it.")
            };
        if (active_info)
            return {
                title: qsTr("What would you like to change?"),
                message: qsTr("Describe the change in your agent’s chat.")
            };
        return {
            title: qsTr("Tell your agent what to analyse"),
            message: qsTr("Describe the task in your agent’s chat, for example what to track or count.")
        };
    }

    // Confirmation text for one change (app.js renderConfirm).
    function change_copy(action, kind, camera, digest, from_agent) {
        const s = camera_state(FrameLab.state, camera);
        const where = camera_display_name(camera);
        const now_digest = s.active && s.active.digest ? s.active.digest : "";
        const now = now_digest !== "" ? describe(now_digest, s.active.name ? s.active.name : "") : null;
        if (action === "stop")
            return {
                title: qsTr("Stop the analysis on %1?").arg(where),
                message: qsTr("%1 stops. It stays on the device, so you can run it again later.").arg(now ? now.name : qsTr("The running analysis")),
                confirm: qsTr("Stop analysis"),
                camera: where,
                from_agent: from_agent
            };
        const target = describe(digest, digest === na_digest && gateway_analysis.name ? gateway_analysis.name : "");
        if (digest === now_digest)
            return {
                title: qsTr("Restart %1 on %2?").arg(target.name).arg(where),
                message: qsTr("This restarts the exact saved analysis."),
                confirm: qsTr("Restart analysis"),
                camera: where,
                from_agent: from_agent
            };
        // Same-named analyses are told apart by version and when they were tested.
        const same = now !== null && target.name === now.name;
        const label = item => item.name + (same && item.note ? " (" + item.note + ")" : "");
        const tested = find_package(FrameLab.packages, digest);
        const report = tested && tested.report ? tested.report : null;
        const parts = [now ? qsTr("It replaces %1. You can switch back to it afterwards.").arg(label(now)) : qsTr("Nothing is running on this camera now.")];
        if (report && report.passed)
            parts.push(qsTr("It passed a test run on %1 sample frames. Check the result in the live video.").arg(report.frames));
        return {
            title: qsTr("Run %1 on %2?").arg(digest !== na_digest ? label(target) : qsTr("the new analysis")).arg(where),
            message: parts.join(" "),
            confirm: kind === "switch" ? qsTr("Switch analysis") : qsTr("Run on camera"),
            camera: where,
            from_agent: from_agent
        };
    }

    function build_confirmation() {
        if (local_change)
            return change_copy(local_change.action, local_change.kind, local_change.camera, local_change.digest, false);
        if (!proposal)
            return null;
        if (proposal.action === "cleanup")
            return {
                title: qsTr("Delete saved analyses from the device?"),
                message: qsTr("Your agent asked to clean up storage on the device. Deleted analyses cannot be run again."),
                confirm: qsTr("Delete"),
                camera: "",
                from_agent: true
            };
        return change_copy(proposal.action === "stop" ? "stop" : "apply", "run", proposal.camera, proposal.digest, true);
    }

    // ---------------------------------------------------------------- actions

    function start_test() {
        if (na_digest === "" || locked)
            return;
        notice = "";
        local_test_digest = na_digest;
        local_test_stage = "testing";
        local_test_message = "";
        FrameLab.test_package(na_digest);
    }

    function ask(action, kind, digest) {
        if (locked)
            return;
        notice = "";
        local_change = {
            action: action,
            kind: kind,
            camera: camera_id,
            digest: digest
        };
    }

    function confirm_change() {
        if (local_change) {
            const change = local_change;
            local_change = null;
            pick = undefined;
            notice = "";
            running_change = {
                action: change.action,
                camera: change.camera,
                digest: change.digest,
                ended: false,
                message: ""
            };
            if (change.action === "stop")
                FrameLab.stop(change.camera);
            else
                FrameLab.apply(change.camera, change.digest);
            return;
        }
        if (proposal) {
            const id = proposal.id;
            notice = "";
            if (FrameLabProposals.confirm(id))
                confirmed_proposal = id;
        }
    }

    function cancel_change() {
        if (local_change) {
            local_change = null;
            return;
        }
        if (proposal)
            FrameLabProposals.decline(proposal.id);
    }

    // FrameLab is no longer busy: decide what the finished operation did.
    function after_busy() {
        if (running_change && !running_change.ended) {
            running_change = Object.assign({}, running_change, {
                ended: true,
                message: FrameLab.message
            });
            change_timer.restart();
            check_change(false);
        }
        if (local_test_stage === "testing") {
            local_test_stage = "checking";
            local_test_message = FrameLab.message;
            test_timer.restart();
            check_test(false);
        }
    }

    // A change succeeded when the device state shows it; otherwise, at the timeout, the
    // device's message is the notice.
    function check_change(at_timeout) {
        if (!running_change || !running_change.ended)
            return;
        const s = camera_state(FrameLab.state, running_change.camera);
        const now = s.active && s.active.digest ? s.active.digest : "";
        const done = running_change.action === "stop" ? now === "" : now === running_change.digest;
        if (done) {
            running_change = null;
            change_timer.stop();
        } else if (at_timeout) {
            notice = running_change.message;
            running_change = null;
        }
    }

    // A test passed when the device marks the analysis ready or its report passed. The
    // client's own result line ("Test passed: …", ExtensionClient::watch_job) also counts, in
    // case the package list does not reflect a passed test.
    function check_test(at_timeout) {
        if (local_test_stage !== "checking")
            return;
        const p = find_package(FrameLab.packages, local_test_digest);
        const passed = (p !== null && (p.ready === true || (p.report && p.report.passed === true))) || local_test_message.indexOf(" passed: ") >= 0;
        if (passed) {
            local_test_stage = "tested";
            test_timer.stop();
        } else if (at_timeout) {
            local_test_stage = "failed";
        }
    }

    function check_proposal() {
        if (confirmed_proposal === "")
            return;
        const outcome = FrameLabProposals.outcome(confirmed_proposal);
        const status = outcome.status ? outcome.status : "";
        if (status === "pending" || status === "confirmed")
            return;
        confirmed_proposal = "";
        if (status === "failed" || status === "stale")
            notice = outcome.detail ? outcome.detail : qsTr("The change did not go through.");
    }

    // Plain words for an agent call in the footer; no paths, digests or ids.
    function call_words(method, path) {
        const p = path.replace(/^\/analytics\//, "/framelab/");
        if (method === "WS")
            return p.indexOf("/proxy") >= 0 ? qsTr("connected to a test") : qsTr("watched the processed video");
        if (p.indexOf("/desktop/v1/focus") === 0)
            return qsTr("opened this panel");
        if (p.indexOf("/desktop/v1/cameras/") === 0)
            return p.endsWith("/frame") ? qsTr("took a camera picture") : qsTr("read a camera area");
        if (p.indexOf("/desktop/") === 0)
            return qsTr("checked Desktop");
        if (p.endsWith("/prepare") || p.endsWith("/test"))
            return qsTr("started a test on the camera");
        if (method === "POST" && p === "/framelab/v1/packages")
            return qsTr("sent a new analysis");
        if (p.endsWith("/extension"))
            return method === "DELETE" ? qsTr("asked to stop an analysis") : qsTr("asked to run an analysis");
        if (p.indexOf("/framelab/v1/cleanup/execute") === 0)
            return qsTr("asked to clean up storage");
        if (p.indexOf("/framelab/v1/cleanup") === 0)
            return qsTr("checked storage");
        if (p.indexOf("/digital-io/outputs") === 0)
            return qsTr("set digital outputs");
        if (method === "GET")
            return qsTr("read the camera status");
        return qsTr("made a request");
    }

    function outcome_words(outcome) {
        if (outcome === "ok")
            return "";
        if (outcome === "proposed")
            return qsTr("waiting for your confirmation");
        return qsTr("did not go through");
    }

    // ---------------------------------------------------------------- analysis area
    // Editing state lives in AppSettings (area_*); the editor is FrameLabAreaEditor on the tile.

    // FrameLabStore.region() of the selected camera; {} when none is saved.
    property var area_saved: ({})
    readonly property bool area_set: !!area_saved && area_saved.kind !== undefined
    readonly property var area_source: AppSettings.area_source_of(camera_item ? camera_item.cap : "")
    readonly property bool area_here: AppSettings.area_editing && AppSettings.area_edit_camera === camera_id
    readonly property bool area_asking: AppSettings.area_leave_action !== "" || area_clear_asked
    property bool area_clear_asked: false
    readonly property string area_unavailable: {
        if (camera_id === "")
            return "";
        if (AppSettings.area_editing && !area_here)
            return qsTr("Finish the area of %1 first.").arg(camera_display_name(AppSettings.area_edit_camera));
        if (!camera_live)
            return qsTr("The area can be set while this camera shows video.");
        if (area_source.length !== 2)
            return qsTr("The video format of this camera is not known yet.");
        return "";
    }

    function refresh_area() {
        area_saved = camera_id !== "" ? FrameLabStore.region(camera_id) : ({});
    }

    function camera_present(id) {
        for (let i = 0; i < CameraModel.rowCount; ++i) {
            const item = CameraModel.get(i).camera_item;
            if (item && item.stable_id === id)
                return true;
        }
        return false;
    }

    function area_open() {
        if (camera_id === "" || area_unavailable !== "" || area_here)
            return;
        area_clear_asked = false;
        AppSettings.area_start(camera_id, area_source, FrameLabStore.region(camera_id));
    }

    function area_save() {
        if (!area_here || area_asking)
            return;
        const geometry = AppSettings.area_geometry(AppSettings.area_draft, AppSettings.area_source);
        if (!geometry)
            return;
        const problem = FrameLabStore.set_region(AppSettings.area_edit_camera, geometry);
        if (problem !== "") {
            // The editor stays open with the store's own message.
            AppSettings.area_error = problem;
            return;
        }
        AppSettings.area_end();
    }

    function area_clear() {
        if (!area_here || area_asking)
            return;
        if (area_set) {
            area_clear_asked = true;
            return;
        }
        AppSettings.area_draft = null;
        AppSettings.area_error = "";
    }

    function area_clear_confirmed() {
        const camera = AppSettings.area_edit_camera;
        area_clear_asked = false;
        if (camera === "")
            return;
        FrameLabStore.clear_region(camera);
        AppSettings.area_end();
    }

    function area_cancel() {
        if (area_clear_asked) {
            area_clear_asked = false;
            return;
        }
        AppSettings.area_request_leave("cancel");
    }

    // "Discard changes?" answered with Discard: end editing, then do what was asked.
    function area_discard() {
        const action = AppSettings.area_leave_action;
        AppSettings.area_end();
        if (action === "hide")
            AppSettings.framelab_visible = false;
        else if (action.indexOf("select:") === 0)
            select_camera(action.slice(7));
    }

    // Another camera was selected while an area is edited: without changes the editor closes;
    // with changes the edited camera is selected again and "Discard changes?" is asked once.
    function area_follow_selection() {
        const edited = AppSettings.area_edit_camera;
        area_clear_asked = false;
        if (edited === "" || camera_id === edited)
            return;
        if (!AppSettings.area_dirty || !camera_present(edited)) {
            AppSettings.area_end();
            return;
        }
        AppSettings.area_leave_action = "select:" + camera_id;
        Qt.callLater(panel.select_camera, edited);
    }

    function area_hint() {
        const draft = AppSettings.area_draft;
        if (draft) {
            const current = area_set && JSON.stringify(draft) === JSON.stringify(AppSettings.area_initial);
            return (current ? qsTr("Current saved area. ") : "") + qsTr("Drag the area to move it, or drag outside it to draw a new one.");
        }
        return AppSettings.area_tool === "circle" ? qsTr("Drag from the center outward.") : qsTr("Drag from one corner to the opposite corner.");
    }

    Connections {
        target: panel
        function onCamera_idChanged() {
            panel.refresh_area();
            panel.area_follow_selection();
        }
    }

    Connections {
        target: FrameLabStore
        function onRegion_changed(camera) {
            if (camera === panel.camera_id)
                panel.refresh_area();
        }
    }

    Connections {
        target: FrameLab
        function onConnection_changed() {
            // The panel is gone with the connection; nothing can be saved from it.
            if (!FrameLab.connected) {
                panel.area_clear_asked = false;
                AppSettings.area_end();
            }
        }
    }

    // ---------------------------------------------------------------- signals

    Timer {
        id: change_timer
        interval: 4000
        onTriggered: panel.check_change(true)
    }

    Timer {
        id: test_timer
        interval: 4000
        onTriggered: panel.check_test(true)
    }

    Connections {
        target: FrameLab
        function onMessage_changed() {
            if (!FrameLab.busy)
                panel.after_busy();
        }
        function onState_changed() {
            panel.refresh_entries();
            panel.check_change(false);
        }
        function onPackages_changed() {
            panel.refresh_entries();
            panel.check_test(false);
        }
        function onConnection_changed() {
            if (!FrameLab.connected) {
                panel.local_change = null;
                panel.running_change = null;
                panel.confirmed_proposal = "";
                panel.local_test_stage = "";
                panel.notice = "";
            }
        }
    }

    Connections {
        target: FrameLabGateway
        function onFocus_requested(camera) {
            AppSettings.framelab_visible = true;
            if (camera !== "")
                panel.select_camera(camera);
        }
        function onNew_analysis_changed() {
            // The agent's own progress replaces a finished test result from this panel.
            if (panel.local_test_stage === "tested" || panel.local_test_stage === "failed")
                panel.local_test_stage = "";
        }
    }

    property int proposal_count: 0
    Connections {
        target: FrameLabProposals
        function onChanged() {
            const count = FrameLabProposals.pending.length;
            if (count > panel.proposal_count)
                AppSettings.framelab_visible = true;
            panel.proposal_count = count;
            panel.check_proposal();
        }
    }

    // ---------------------------------------------------------------- layout

    Rectangle {
        anchors.left: parent.left
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        width: 1
        color: Colour.framelab_panel_border
    }

    Flickable {
        id: flick
        anchors.fill: parent
        clip: true
        contentWidth: width
        contentHeight: content.implicitHeight + 32
        boundsBehavior: Flickable.StopAtBounds

        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: content
            x: 16
            y: 16
            width: flick.width - 32
            spacing: 14

            // 1. Camera and connection
            ColumnLayout {
                spacing: 2
                Layout.fillWidth: true

                Text {
                    text: panel.camera_id !== "" ? panel.camera_name : qsTr("No camera selected")
                    font: AppFont.framelab_camera
                    color: Colour.text
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                Text {
                    text: FrameLab.connected ? qsTr("FrameLab connected") : qsTr("FrameLab not connected")
                    font: AppFont.framelab_small
                    color: Colour.framelab_subtle_text
                    Layout.fillWidth: true
                }
            }

            // 2. Four readings
            GridLayout {
                columns: 2
                columnSpacing: 12
                rowSpacing: 10
                Layout.fillWidth: true

                FrameLabReading {
                    label: qsTr("Camera")
                    kind: panel.readings[0].kind
                    word: panel.readings[0].word
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                }
                FrameLabReading {
                    label: qsTr("Video")
                    kind: panel.readings[1].kind
                    word: panel.readings[1].word
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                }
                FrameLabReading {
                    label: qsTr("Analysis")
                    kind: panel.readings[2].kind
                    word: panel.readings[2].word
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                }
                FrameLabReading {
                    label: qsTr("New analysis")
                    kind: panel.readings[3].kind
                    word: panel.readings[3].word
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                }
            }

            // 3. Problem, in the device's own words
            FrameLabProblemCard {
                visible: panel.problem !== null
                title: panel.problem ? panel.problem.title : ""
                lead: panel.problem ? panel.problem.lead : ""
                message: panel.problem ? panel.problem.message : ""
                request: panel.problem ? panel.problem.request : ""
                error: panel.problem ? panel.problem.error : false
                Layout.fillWidth: true
                Layout.preferredHeight: implicitHeight
            }

            // 4. Change waiting for confirmation
            FrameLabConfirmCard {
                visible: panel.confirmation !== null
                title: panel.confirmation ? panel.confirmation.title : ""
                message: panel.confirmation ? panel.confirmation.message : ""
                camera_name: panel.confirmation ? panel.confirmation.camera : ""
                from_agent: panel.confirmation ? panel.confirmation.from_agent : false
                confirm_text: panel.confirmation ? panel.confirmation.confirm : ""
                Layout.fillWidth: true
                Layout.preferredHeight: implicitHeight
                onConfirmed: panel.confirm_change()
                onCancelled: panel.cancel_change()
            }

            // 5. Next step
            ColumnLayout {
                visible: !(panel.problem && panel.problem.from_step)
                spacing: 4
                Layout.fillWidth: true

                Text {
                    text: panel.step.title
                    font: AppFont.framelab_title
                    color: Colour.text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                Text {
                    visible: text.length > 0
                    text: panel.step.message
                    font: AppFont.framelab_text
                    color: Colour.text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                }
            }

            // 6. Analysis on this camera
            ColumnLayout {
                spacing: 6
                Layout.fillWidth: true

                Text {
                    text: qsTr("Analysis on this camera")
                    font: AppFont.framelab_title
                    color: Colour.text
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                Repeater {
                    model: panel.entries

                    delegate: FrameLabAnalysisOption {
                        required property var modelData

                        title: modelData.title
                        note: panel.entry_note(modelData)
                        on_camera: modelData.digest === panel.active_digest
                        checked: modelData.digest === panel.chosen
                        enabled: !panel.locked
                        Layout.fillWidth: true
                        onClicked: panel.pick = modelData.digest
                    }
                }

                Text {
                    text: {
                        if (panel.camera_id === "")
                            return qsTr("Connect a camera to switch analyses.");
                        if (panel.selection_changed)
                            return qsTr("Nothing changes on the camera until you confirm.");
                        if (panel.entries.length > 1)
                            return qsTr("Pick another entry to switch. Only analyses that passed a test run are listed.");
                        return qsTr("No saved analyses are ready for the current device runtime. Ask your agent to prepare and test one.");
                    }
                    font: AppFont.framelab_small
                    color: Colour.framelab_subtle_text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                }

                Flow {
                    spacing: 8
                    Layout.fillWidth: true

                    FrameLabButton {
                        visible: panel.camera_id !== "" && (panel.na_untested || (panel.na_failed && panel.na_fresh))
                        primary: true
                        text: qsTr("Test on camera")
                        enabled: !panel.locked
                        onClicked: panel.start_test()
                    }

                    FrameLabButton {
                        visible: panel.camera_id !== "" && panel.na_ready
                        primary: true
                        text: qsTr("Run on camera")
                        enabled: !panel.locked
                        onClicked: panel.ask("apply", "run", panel.na_digest)
                    }

                    FrameLabButton {
                        visible: panel.active_info !== null
                        text: qsTr("Stop analysis")
                        enabled: !panel.locked
                        onClicked: panel.ask("stop", "stop", "")
                    }

                    FrameLabButton {
                        visible: panel.camera_id !== ""
                        text: qsTr("Switch analysis")
                        enabled: !panel.locked && panel.selection_changed
                        onClicked: {
                            if (panel.chosen === "")
                                panel.ask("stop", "stop", "");
                            else
                                panel.ask("apply", "switch", panel.chosen);
                        }
                    }
                }
            }

            // 6b. Analysis area of this camera
            ColumnLayout {
                visible: panel.camera_id !== ""
                spacing: 6
                Layout.fillWidth: true

                Text {
                    text: qsTr("Analysis area")
                    font: AppFont.framelab_title
                    color: Colour.text
                    Layout.fillWidth: true
                    Accessible.role: Accessible.Heading
                    Accessible.name: text
                }

                Text {
                    text: panel.area_set ? qsTr("Analysis area: set") : qsTr("Analysis area: not set")
                    font: AppFont.framelab_text
                    color: Colour.text
                    Layout.fillWidth: true
                }

                // Not editing: the entry point.
                FrameLabButton {
                    visible: !panel.area_here
                    text: panel.area_set ? qsTr("Change analysis area") : qsTr("Set analysis area")
                    enabled: panel.area_unavailable === ""
                    onClicked: panel.area_open()
                }

                Text {
                    visible: !panel.area_here && panel.area_unavailable !== ""
                    text: panel.area_unavailable
                    font: AppFont.framelab_small
                    color: Colour.framelab_subtle_text
                    wrapMode: Text.WordWrap
                    Layout.fillWidth: true
                }

                // Editing: shape, hint, Save / Clear / Cancel.
                ColumnLayout {
                    visible: panel.area_here
                    spacing: 6
                    Layout.fillWidth: true

                    Text {
                        visible: AppSettings.area_note !== ""
                        text: AppSettings.area_note
                        font: AppFont.framelab_small
                        color: Colour.framelab_caution
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }

                    Text {
                        text: qsTr("Shape for a new area")
                        font: AppFont.framelab_label
                        color: Colour.framelab_subtle_text
                        Layout.fillWidth: true
                    }

                    RowLayout {
                        spacing: 6
                        Layout.fillWidth: true

                        Repeater {
                            model: [
                                {
                                    tool: "rectangle",
                                    label: qsTr("Rectangle")
                                },
                                {
                                    tool: "square",
                                    label: qsTr("Square")
                                },
                                {
                                    tool: "circle",
                                    label: qsTr("Circle")
                                }
                            ]

                            delegate: FrameLabButton {
                                required property var modelData
                                text: modelData.label
                                primary: AppSettings.area_tool === modelData.tool
                                enabled: !panel.area_asking
                                Accessible.role: Accessible.RadioButton
                                Accessible.checkable: true
                                Accessible.checked: AppSettings.area_tool === modelData.tool
                                Layout.fillWidth: true
                                Keys.onEscapePressed: panel.area_cancel()
                                onClicked: AppSettings.area_tool = modelData.tool
                            }
                        }
                    }

                    Text {
                        text: panel.area_hint()
                        font: AppFont.framelab_small
                        color: Colour.framelab_subtle_text
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }

                    Text {
                        text: qsTr("Keyboard: click the picture or press Tab to reach it. Arrow keys move the area, Ctrl with an arrow moves ten pixels, Shift with an arrow changes the size. Enter places an area when there is none. Escape cancels.")
                        font: AppFont.framelab_small
                        color: Colour.framelab_subtle_text
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }

                    Text {
                        visible: AppSettings.area_error !== ""
                        text: AppSettings.area_error
                        font: AppFont.framelab_text
                        color: Colour.framelab_error
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                        Accessible.role: Accessible.AlertMessage
                        Accessible.name: text
                    }

                    RowLayout {
                        visible: !panel.area_asking
                        spacing: 6
                        Layout.fillWidth: true

                        FrameLabButton {
                            primary: true
                            text: qsTr("Save area")
                            enabled: AppSettings.area_draft !== null && AppSettings.area_dirty
                            Layout.fillWidth: true
                            Keys.onEscapePressed: panel.area_cancel()
                            onClicked: panel.area_save()
                        }

                        FrameLabButton {
                            text: qsTr("Clear area")
                            enabled: panel.area_set || AppSettings.area_draft !== null
                            Layout.fillWidth: true
                            Keys.onEscapePressed: panel.area_cancel()
                            onClicked: panel.area_clear()
                        }

                        FrameLabButton {
                            text: qsTr("Cancel")
                            Layout.fillWidth: true
                            Keys.onEscapePressed: panel.area_cancel()
                            onClicked: panel.area_cancel()
                        }
                    }

                    FrameLabConfirmCard {
                        visible: AppSettings.area_leave_action !== ""
                        title: qsTr("Discard changes?")
                        message: qsTr("Your changes to the area of %1 are not saved.").arg(panel.camera_name)
                        camera_name: panel.camera_name
                        confirm_text: qsTr("Discard changes")
                        Layout.fillWidth: true
                        Layout.preferredHeight: implicitHeight
                        onConfirmed: panel.area_discard()
                        onCancelled: AppSettings.area_leave_action = ""
                    }

                    FrameLabConfirmCard {
                        visible: panel.area_clear_asked && AppSettings.area_leave_action === ""
                        title: qsTr("Clear the analysis area?")
                        message: qsTr("The area saved for %1 is removed.").arg(panel.camera_name)
                        camera_name: panel.camera_name
                        confirm_text: qsTr("Clear area")
                        Layout.fillWidth: true
                        Layout.preferredHeight: implicitHeight
                        onConfirmed: panel.area_clear_confirmed()
                        onCancelled: panel.area_clear_asked = false
                    }
                }
            }

            // 7. Footer: agent connection and the last agent call
            Rectangle {
                color: Colour.framelab_card_border
                opacity: 0.5
                Layout.fillWidth: true
                Layout.preferredHeight: 1
            }

            Text {
                text: FrameLabGateway.running ? qsTr("Agent connection is on.") : qsTr("Agent connection is off.")
                font: AppFont.framelab_small
                color: Colour.framelab_subtle_text
                Layout.fillWidth: true
            }

            ListView {
                visible: FrameLabActivity.count > 0
                interactive: false
                clip: true
                model: FrameLabActivity
                Layout.fillWidth: true
                Layout.preferredHeight: 18

                delegate: Text {
                    required property var time
                    required property string method
                    required property string path
                    required property string outcome

                    width: ListView.view ? ListView.view.width : 0
                    height: 18
                    text: {
                        const result = panel.outcome_words(outcome);
                        return qsTr("Last agent call: %1, %2").arg(panel.call_words(method, path)).arg(Qt.formatTime(time, "hh:mm")) + (result.length > 0 ? " · " + result : "");
                    }
                    font: AppFont.framelab_small
                    color: Colour.framelab_subtle_text
                    elide: Text.ElideRight
                }
            }

            // 8. FrameLab tools window
            Flow {
                spacing: 8
                Layout.fillWidth: true

                FrameLabButton {
                    text: qsTr("Describe your task")
                    onClicked: AppSettings.framelab_tools_requested(0)
                }

                FrameLabButton {
                    text: qsTr("Saved analyses")
                    onClicked: AppSettings.framelab_tools_requested(1)
                }

                FrameLabButton {
                    text: qsTr("Agent activity")
                    onClicked: AppSettings.framelab_tools_requested(2)
                }
            }
        }
    }
}
